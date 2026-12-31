import type { StarAiGroup } from "@pi-desktop/shared";
import { starAiError, type StarAiSession } from "./star-ai-session";
import { createStarAiTransport, type StarAiTransportError, type StarAiTransportEvent } from "./star-ai-transport";

export type StarAiRoute = StarAiGroup & { providerId: string };
type Endpoint = { baseUrl: string; secretValue: string };
type Transport = ReturnType<typeof createStarAiTransport>;
type Bound = Endpoint & { group: string; transport: Transport };
type Owner = { accountId: number; sid: string; signal: AbortSignal };
export type StarAiBindingOptions = {
  onTransportError?: (error: StarAiTransportError) => void;
  onTransportEvent?: (event: StarAiTransportEvent) => void;
  timing?: (phase: string, ms: number) => void;
};

/** Unlike discovery failure, the permissions in a rejected publication are known. */
export class StarAiPublicationError extends Error {}

/** One live loopback per login/provider/group, not per HTTP request or catalog revision. */
export function createStarAiBindings(account: StarAiSession, options?: StarAiBindingOptions) {
  let owner: Owner | undefined;
  const active = new Map<string, Bound>();
  const preparing = new Set<Transport>();
  const draining = new Map<Transport, string>();

  function close() {
    owner?.signal.removeEventListener("abort", close);
    owner = undefined;
    for (const { transport } of active.values()) transport.close();
    active.clear();
    for (const transport of preparing) transport.close();
    preparing.clear();
    for (const transport of draining.keys()) transport.close();
    draining.clear();
  }

  function checkLogin(expected: Owner | undefined): asserts expected is Owner {
    if (!expected || expected !== owner || expected.signal.aborted) {
      throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
    }
  }

  // Apply the intersection before awaiting model metadata or Host publication.
  // A failed write must neither restore withdrawn permissions nor grant new ones.
  function restrict(groups: StarAiGroup[], login: Owner) {
    if (login.signal.aborted) throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
    if (owner?.signal !== login.signal) {
      close();
      owner = login;
      login.signal.addEventListener("abort", close, { once: true });
    }
    const grants = new Map(groups.map(group => [group.id, group.chatModels ?? []]));
    for (const [id, { group, transport }] of active) {
      const models = grants.get(group);
      if (models) transport.restrictModels(models);
      else {
        active.delete(id);
        transport.close();
      }
    }
    for (const [transport, group] of draining) transport.restrictModels(grants.get(group) ?? []);
  }

  function suspend() {
    for (const { transport, group } of active.values()) {
      draining.set(transport, group);
      transport.retire();
    }
    active.clear();
  }

  // Directory operations are serialized by the account. Shutdown and logout
  // can interrupt any await, including an already submitted Host transaction.
  async function configure(routes: StarAiRoute[], publish: (groups: (StarAiRoute & Endpoint)[]) => Promise<unknown>) {
    const login = owner;
    checkLogin(login);
    const started = performance.now();
    const groups: (StarAiRoute & Endpoint)[] = [];
    const commits: (() => void)[] = [];
    const byId = new Map(routes.map(route => [route.providerId, route]));
    for (const [id, binding] of active) {
      if (byId.get(id)?.id === binding.group) continue;
      active.delete(id);
      binding.transport.close();
    }
    try {
      for (const route of routes) {
        const old = active.get(route.providerId);
        const models = route.chatModels ?? [];
        if (old) {
          groups.push({ ...route, baseUrl: old.baseUrl, secretValue: old.secretValue });
          commits.push(() => old.transport.extendModels(models));
          continue;
        }
        const transport = createStarAiTransport(
          (target, body, signal, timing) => account.submitChat(target, body, signal, login.sid, timing),
          { onError: options?.onTransportError, onEvent: options?.onTransportEvent,
            onDrained: () => { draining.delete(transport); } },
        );
        preparing.add(transport);
        const { baseUrl, secretValue, commit } = await transport.bind({ accountId: login.accountId, group: route.id, models });
        checkLogin(login);
        groups.push({ ...route, baseUrl, secretValue });
        commits.push(() => {
          commit();
          active.set(route.providerId, { group: route.id, transport, baseUrl, secretValue });
          preparing.delete(transport);
        });
      }
      const bound = performance.now();
      options?.timing?.("bind", bound - started);
      checkLogin(login);
      try {
        await publish(groups);
      } catch (cause) {
        checkLogin(login);
        throw new StarAiPublicationError("StarAI directory publication failed.", { cause });
      }
      options?.timing?.("host", performance.now() - bound);
      checkLogin(login);
      for (const commit of commits) commit();
    } finally {
      for (const transport of preparing) transport.close();
      preparing.clear();
    }
  }

  return { restrict, configure, suspend, close,
    // Only the main process can submit through a published, currently granted route.
    async workbenchChat(model: string, body: Record<string, unknown>, signal: AbortSignal, preferred?: string) {
      const first = preferred && active.get(preferred);
      const route = first && first.transport.accepts(model) ? first
        : Array.from(active.values()).find(item => item.transport.accepts(model));
      if (!route) throw starAiError("STARAI_MODEL_UNAVAILABLE", "StarAI model unavailable for this account.");
      return fetch(`${route.baseUrl}/chat/completions`, {
        method: "POST", redirect: "error", signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${route.secretValue}` },
        body: JSON.stringify({ ...body, model }),
      });
    },
    get accountId() { return owner?.accountId; },
    get size() { return active.size; },
  };
}
