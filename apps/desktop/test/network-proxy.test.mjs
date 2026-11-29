import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { createStarAiTransport } from "../electron/main/star-ai-transport.ts";

const { build } = createRequire(
  new URL("../../../packages/agent-runtime/package.json", import.meta.url),
)("esbuild");

const electronProxy = await readFile(
  new URL("../electron/main/network-proxy.ts", import.meta.url),
  "utf8",
);
const sidecarSource = await readFile(
  new URL("../../../packages/agent-runtime/src/sidecar.ts", import.meta.url),
  "utf8",
);
const nodeProxy = await readFile(
  new URL("../../../packages/agent-runtime/src/node-proxy.ts", import.meta.url),
  "utf8",
);
const hostProcess = await readFile(
  new URL("../../../packages/host-runtime/src/host-process.ts", import.meta.url),
  "utf8",
);
const hostProxy = await readFile(
  new URL("../../../crates/host-core/src/network_proxy.rs", import.meta.url),
  "utf8",
);

test("Electron main applies Chromium proxy and net.fetch", () => {
  assert.match(electronProxy, /ses\.setProxy\(config\)/);
  assert.match(electronProxy, /net\.fetch\.bind\(net\)/);
  assert.match(electronProxy, /session-created/);
  assert.match(electronProxy, /pi-desktop\/network\/testProxy|PROXY_TEST_URL/);
  assert.match(electronProxy, /PI_DESKTOP_PROXY_JSON/);
  assert.match(electronProxy, /startAuthenticatedProxyRelay/);
  assert.match(electronProxy, /proxyHasCredentials/);
});

test("sidecar reconfigures undici without a restart", () => {
  assert.match(sidecarSource, /applyNodeNetworkProxy/);
  assert.match(sidecarSource, /sidecar\.configure/);
  assert.match(nodeProxy, /ProxyAgent/);
  assert.match(nodeProxy, /socks5Connect/);
  assert.match(nodeProxy, /setGlobalDispatcher/);
});

test("host-core marketplace curl uses --proxy and Bash does not inherit env", () => {
  assert.match(hostProxy, /curl_proxy_args/);
  assert.match(hostProxy, /"--proxy"/);
  assert.match(hostProcess, /stripProxyEnv\(process\.env\)/);
});

test("main fetch routes loopback requests to Node fetch so StarAI transport stays reachable without weakening CSRF checks", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-network-proxy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const electronStub = join(dir, "electron.mjs");
  const runtimeStub = join(dir, "runtime.mjs");
  const relayStub = join(dir, "relay.mjs");
  await writeFile(
    electronStub,
    "export const app = { on() {} };\nexport const net = { fetch: globalThis.fetch };\nexport const session = { defaultSession: { setProxy: async () => {}, resolveProxy: async () => 'DIRECT' }, fromPartition: () => ({ setProxy: async () => {}, fetch: globalThis.fetch }) };\n",
  );
  await writeFile(
    runtimeStub,
    "export async function startAuthenticatedProxyRelay() { throw new Error('unused'); }\n",
  );
  await writeFile(
    relayStub,
    "export async function startSystemProxyRelay() { throw new Error('unused'); }\n",
  );
  const out = join(dir, "network-proxy.mjs");
  await build({
    entryPoints: [fileURLToPath(new URL("../electron/main/network-proxy.ts", import.meta.url))],
    outfile: out,
    bundle: true,
    platform: "node",
    format: "esm",
    alias: {
      electron: electronStub,
      "@pi-desktop/agent-runtime": runtimeStub,
      "@pi-desktop/agent-runtime/system-proxy-relay": relayStub,
    },
  });
  const { isLoopbackFetchInput, createMainFetch } = await import(pathToFileURL(out).href);

  // Loopback detection across string, URL, and Request inputs.
  assert.equal(isLoopbackFetchInput("http://127.0.0.1:64745/v1/chat/completions"), true);
  assert.equal(isLoopbackFetchInput(new URL("http://localhost:11434/v1/models")), true);
  assert.equal(isLoopbackFetchInput(new Request("http://[::1]:8080/v1/chat")), true);
  assert.equal(isLoopbackFetchInput("https://starlinkaisite.com/pg/chat/completions"), false);
  assert.equal(isLoopbackFetchInput("https://127.0.0.1.evil.example/v1"), false);
  assert.equal(isLoopbackFetchInput("https://localhost.evil.example/v1"), false);

  // Chromium net.fetch injects `Sec-Fetch-Site: none`; StarAI loopback transport must still
  // reject Chromium-style browser metadata while createMainFetch succeeds via Node fetch.
  const calls = [];
  const simulatedNetFetch = async (input, init = {}) => {
    calls.push("chromium");
    const headers = new Headers(init.headers);
    headers.set("Sec-Fetch-Site", "none");
    return globalThis.fetch(input, { ...init, headers });
  };
  const nodeFetch = async (input, init) => {
    calls.push("node");
    return globalThis.fetch(input, init);
  };
  const mainFetch = createMainFetch(simulatedNetFetch, nodeFetch);

  const transport = createStarAiTransport(async () =>
    Response.json({ id: "cmpl-1", choices: [{ message: { role: "assistant", content: "ok" } }] }),
  );
  t.after(() => transport.close());
  const binding = await transport.bind({ accountId: 42, group: "gpt", models: ["gpt-6.2-sol"] });
  binding.commit();

  const init = {
    method: "POST",
    headers: {
      Authorization: `Bearer ${binding.secretValue}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model: "gpt-6.2-sol", messages: [] }),
  };

  // Direct Chromium net.fetch with Sec-Fetch-Site is still refused (403).
  const blocked = await simulatedNetFetch(`${binding.baseUrl}/chat/completions`, init);
  assert.equal(blocked.status, 403);

  // createMainFetch routes loopback to native Node fetch and succeeds (200).
  calls.length = 0;
  const ok = await mainFetch(`${binding.baseUrl}/chat/completions`, init);
  assert.equal(ok.status, 200);
  assert.deepEqual(calls, ["node"]);

  // Remote URLs still route to Chromium fetch.
  const remoteStubFetch = createMainFetch(
    async () => new Response("via-chromium"),
    async () => new Response("via-node"),
  );
  assert.equal(await (await remoteStubFetch("https://api.openai.com/v1/models")).text(), "via-chromium");
});
