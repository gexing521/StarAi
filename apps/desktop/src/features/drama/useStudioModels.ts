import { useEffect, useMemo, useState } from "react";
import type { CanvasVideoProfile, StudioTurnModels } from "@pi-desktop/shared";
import { api } from "../../lib/api";
import { sessionAllows } from "../../lib/remote-session-safety";
import { useAppStore } from "../../stores/app-store";
import { chatRoutes, preferences, resolveChat, routeEffort, workspaces, type Choices } from "./studio-models";
import type { WorkPanelTab } from "../../lib/work-panel-tabs";

export function useStudioModels(tab?: WorkPanelTab) {
  const session = useAppStore(s => tab ? s.sessions.find(item => item.id === s.activeSessionId) : undefined);
  const path = session?.projectPath;
  const providers = useAppStore(s => tab && s.providers);
  const providerModels = useAppStore(s => tab && s.providerModels);
  const settings = useAppStore(s => tab && s.settings);
  const status = useAppStore(s => tab && s.starAiDirectory);
  const [edited, setEdited] = useState<{ tab: WorkPanelTab; path: string; models: Choices }>();
  const [dialog, setDialog] = useState<WorkPanelTab>();
  const [catalog, setCatalog] = useState<{ tab: WorkPanelTab; profiles: CanvasVideoProfile[] }>();
  const [failed, setFailed] = useState(false);
  const open = !!tab && dialog === tab;
  const models = useMemo(() => {
    if (edited && edited.tab === tab && edited.path === path) return edited.models;
    return path && workspaces().find(path)?.models || preferences(undefined);
  }, [edited, path, tab]);
  const routes = useMemo(() => providers && providerModels
    ? chatRoutes({ providers, providerModels, settings }) : [], [providers, providerModels, settings]);
  const preferred = settings?.defaultProviderId ?? session?.providerId;
  const route = resolveChat(models, routes, preferred);
  const allowed = !!session && !session.remoteWorkspace && !!path && sessionAllows(session, "canConfigureModel")
    && sessionAllows(session, "canUseLocalTools") && sessionAllows(session, "canReadWorkspace");
  const binding: StudioTurnModels | undefined = route && allowed && route.tools !== false
    ? { ...models, providerId: route.providerId, thinkingLevel: routeEffort(route, models.thinkingLevel) } : undefined;
  const profiles = catalog?.tab === tab ? catalog?.profiles : undefined;

  useEffect(() => { setDialog(undefined); setFailed(false); }, [tab, path]);
  useEffect(() => {
    if (!tab) return;
    let current = true;
    void api.studioVideoModels().then(profiles => {
      if (current) setCatalog({ tab, profiles });
    }).catch(() => { if (current) setCatalog({ tab, profiles: [] }); });
    return () => { current = false; };
  }, [tab, status, open]);

  function save(next: Choices) {
    if (!tab || !path || !allowed || useAppStore.getState().activeSessionId !== session?.id) return;
    const models = preferences(next);
    setFailed(!workspaces().remember(path, models));
    setEdited({ tab, path, models });
    setDialog(undefined);
  }

  return { models, routes, preferred, path, allowed, binding, failed, open, save,
    profiles, videos: profiles?.map(profile => profile.model),
    show: () => setDialog(tab), close: () => setDialog(undefined) };
}
