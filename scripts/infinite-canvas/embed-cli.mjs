import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// These edits only touch a disposable, pinned upstream checkout. Keep its
// server storage, socket bridge, MCP schemas, dispatch and transaction engine.
export async function embedCli(root) {
  async function adapt(file, changes) {
    const path = join(root, file);
    let source = await readFile(path, "utf8");
    for (const [before, after] of changes) {
      if (source.split(before).length !== 2) throw new Error(`Check upstream ${file}: ${before}`);
      source = source.replace(before, () => after);
    }
    await writeFile(path, source);
  }
  const ui = (file, edits) => adapt(`packages/workbench/src/${file}`, edits);
  // The kernel binds an ephemeral port. Desktop children must not publish a
  // global discovery file or join a different process on a locked workspace.
  await adapt("apps/cli/src/cli.ts", [
    ['port < 1', 'port < (desktop ? 0 : 1)'],
    ['await writeFile(urlFile, service.url);', 'if (!desktop) await writeFile(urlFile, service.url);'],
    ['saveConfig({ url: service.url });', 'if (!desktop) saveConfig({ url: service.url });'],
    ['{ type: "ready", url: service.url }', '{ type: "ready", url: service.url, token, socketKey }'],
    ['import { runPluginCommand }', 'import { token, socketKey } from "../../../packages/server/src/desktop-access";\nimport { runPluginCommand }'],
  ]);
  await writeFile(join(root, "packages/server/src/desktop-access.ts"), `import { randomBytes } from "node:crypto";
export const token = randomBytes(32).toString("hex");
export const socketKey = randomBytes(32).toString("hex");
`);
  await adapt("packages/server/src/server/http.ts", [
    ['import { ModelTasks }', 'import { token, socketKey } from "../desktop-access";\nimport { ModelTasks }'],
    ['app.disable("x-powered-by");', `app.disable("x-powered-by");
    app.use((req, res, next) => {
        if (req.headers.authorization !== "Bearer " + token) return void res.sendStatus(403);
        next();
    });`],
    ['if (options) mountNetwork(app);', ''],
    ['if (options?.plugins) mountPlugins(app, options.plugins);', ''],
    ['if (options) mountModels(app, options.storage, options.tasks ?? new ModelTasks(options.storage));', ''],
    ['session.updateState(req.query.clientId as string, req.body.snapshot, req.body.pluginTools === true);', `session.updateState(req.query.clientId as string, req.body.snapshot, false);
        if (process.connected) process.send?.({ type: "canvas", clientId: req.query.clientId, projectId: req.body.snapshot?.projectId ?? null });`],
    ['req.headers.origin !== `http://${req.headers.host}`', 'req.headers.origin !== process.env.CANVAS_GUEST_ORIGIN || req.headers["sec-websocket-protocol"] !== socketKey'],
    ['session.openEvents(clientId, client);', `session.openEvents(clientId, client);
            client.once("close", () => { if (process.connected) process.send?.({ type: "closed", clientId }); });`],
  ]);
  // Keep user channel scripts inside Chromium, never in the CLI process. The
  // StarAI adapter uses the desktop confirmation path and server asset store.
  // Bind even delayed storage writes to the serving process, not whichever
  // project's window is active when a request reaches the protocol handler.
  await ui("lib/storage-request.ts", [
    ['const response = await fetch(path, init);', 'const headers = new Headers(init?.headers); headers.set("x-workbench-key", window.canvasSocket.key);\n        const response = await fetch(path, { ...init, headers });'],
  ]);
  // Desktop mounts are distinct from CLI processes. A new document must not
  // publish presence for a previous chat, even within one shared library.
  await ui("stores/use-canvas-mcp-store.ts", [
    ['export const canvasMcpClientId = crypto.randomUUID();', 'export const canvasMcpClientId = window.canvasSocket.clientId;'],
  ]);
  await ui("pages/canvas/index.tsx", [
    ['const recent = mode === "recent" ? projects[0]?.id : undefined;', `const recent = searchParams.has("entry")
            ? projects.find(project => project.id === window.canvasSocket.resumeId)?.id
            : mode === "recent" ? projects[0]?.id : undefined;`],
    ['if (id) navigate(`/canvas/${id}${query}`);', `if (id && searchParams.has("entry")) navigate(\`/canvas/\${id}\`, { replace: true });
            else if (id) navigate(\`/canvas/\${id}\${query}\`);`],
  ]);
  await ui("components/agent/canvas-mcp-bridge.tsx", [
    ['if (!response.ok) throw new Error("CANVAS_CONNECTION_FAILED");', `if (!response.ok) throw new Error("CANVAS_CONNECTION_FAILED");
    if (path === "/canvas/state" && ((body as { snapshot?: { projectId: string } }).snapshot?.projectId || !window.canvasSocket.autoOpen)) {
        window.parent.postMessage("workbench-ready", "*");
    }`],
    ['headers: { "content-type": "application/json" }', 'headers: { "content-type": "application/json", "x-workbench-key": window.canvasSocket.key }'],
    ['publishTimer = setTimeout(() => void publish().catch(reportError), 300);', 'void publish().catch(reportError);'],
  ]);
  await ui("startup/local.ts", [
    ['fetch("/api/storage/projects")', 'fetch("/api/storage/projects", { headers: { "x-workbench-key": window.canvasSocket.key } })'],
    ['initializeNetwork(createLocalNetwork(location.origin));', 'const { createBrowserNetwork } = await import("../services/network/browser");\n    initializeNetwork(createBrowserNetwork());'],
    ['initializeChannels(createHttpChannels());', 'const { createBrowserChannels } = await import("../services/channels/browser");\n    initializeChannels(createBrowserChannels());'],
    ['const { createHttpModels } = await import("../services/api/models/http");', 'const { createBrowserModels } = await import("../services/api/models/browser");'],
    ['initializeModels(createHttpModels());', 'initializeModels(createBrowserModels());'],
    ['initializePlugins(createHttpPlugins());', 'initializePlugins({ ...createHttpPlugins(), list: async () => [], config: async () => ({ skipThirdPartyPlugins: true }) });'],
  ]);
  await ui("lib/local-socket.ts", [
    ['new WebSocket(`ws://${location.host}${path}`)', 'new WebSocket(window.canvasSocket.url + path, window.canvasSocket.key)'],
  ]);
  await ui("services/storage-inspection/http.ts", [
    ['async openFolder() { await requestStorage("/api/storage-inspection/open-folder", { method: "POST" }); },', ''],
  ]);
  // Desktop paths never cross MCP. A short-lived reference resolves once to
  // bytes in the active guest, which owns decoding, thumbnails and persistence.
  await ui("lib/agent/agent-site-tools.ts", [
    ['import { useAssetStore, type Asset }', 'import { requestStorage } from "@workbench/lib/storage-request";\nimport { useAssetStore, flushAssetWrites, type Asset }'],
    ['let media: ReturnType<typeof assetNode>;', `let media: ReturnType<typeof assetNode>;
            let imported: string | undefined;
            if (typeof input.storageKey === "string" && /^desktop-import:[a-f0-9-]{36}$/.test(input.storageKey)) {
                const response = await requestStorage("/desktop-media/" + input.storageKey.slice(15), { signal });
                const blob = await response.blob();
                const kind = blob.type.split("/")[0];
                if (kind !== "image" && kind !== "video" && kind !== "audio") throw new Error("INVALID_ARGUMENTS");
                if (!useAssetStore.getState().hydrated) throw new Error("ASSET_NOT_FOUND");
                signal.throwIfAborted();
                imported = await saveMediaAsset(blob, kind, { title: String(input.title || "Media"), source: "StarAI", note: "" }, signal);
                await flushAssetWrites();
                signal.throwIfAborted();
                input = { ...input, assetId: imported };
            }`],
    ['return { nodeId: id, nodeType: media.nodeType,', 'return { nodeId: id, ...(imported && { assetId: imported }), nodeType: media.nodeType,'],
  ]);
  await ui("layouts/user-layout.tsx", [['<AgentPanel />', '']]);
  // Chromium resolves prefers-color-scheme inside the iframe from StarAI's
  // color-scheme, including explicit overrides of the operating system theme.
  // Use it before first paint and in the reactive store. Do not hydrate or
  // overwrite the standalone workbench's saved theme.
  const schemeQuery = 'matchMedia("(prefers-color-scheme: dark)")';
  await adapt("apps/cli/ui/index.html", [
    [/var s = JSON\.parse\(localStorage\.getItem\("infinite-canvas:theme_store"\).*\n\s*var t = [^;]+;/,
      `var t = ${schemeQuery}.matches ? "dark" : "light";`],
  ]);
  await ui("stores/use-theme-store.ts", [
    ['import { persist } from "zustand/middleware";', ''],
    [/export const useThemeStore = create<ThemeStore>\(\)\(\s*persist\([\s\S]*?\n\);/, `const scheme = ${schemeQuery};
const currentTheme = (): ThemeName => scheme.matches ? "dark" : "light";
export const useThemeStore = create<ThemeStore>((set) => ({
    baseTheme: currentTheme(), theme: currentTheme(), appearance: null, selection: null,
    setTheme: (baseTheme) => set({ baseTheme, theme: baseTheme, selection: null }),
}));
scheme.addEventListener("change", () => useThemeStore.getState().setTheme(currentTheme()));`],
  ]);
  await ui("components/canvas/canvas-toolbar.tsx", [
    [/<div [^>]+>主题模式<\/div>[\s\S]*?<div className="mt-3 px-1 pb-1.5 text-\[11px\] font-medium opacity-50">网格样式<\/div>/,
      '<div className="px-1 pb-1.5 text-[11px] font-medium opacity-50">网格样式</div>'],
    [/function CanvasThemeButton\([\s\S]*?\n}\n/, ''],
  ]);
  await ui("components/layout/builtin-application-actions.tsx", [
    [/const themeTitle = [^;]+;/, ''],
    [/\{ id: "builtin:theme",[\s\S]*?title=\{themeTitle\} \/> },/, ''],
    ['{ id: "builtin:agent", type: "content" as const, title: "Agent", content: <CanvasAgentAction /> },', ''],
  ]);
  await ui("components/layout/app-config-modal.tsx", [
    ['{ id: "builtin:external-agent",', '{ hidden: true, id: "builtin:external-agent",'],
    ['{ id: "builtin:plugins",', '{ hidden: true, id: "builtin:plugins",'],
  ]);
  await ui("pages/create/index.tsx", [
    ['useState<CreateMode>("agent")', 'useState<CreateMode>("image")'],
    ['requestedType === "agent" || ', ''],
    ['if (agent.threads.some((thread) => thread.id === id)) setType("agent");', 'if (agent.threads.some((thread) => thread.id === id)) return;'],
  ]);
  await ui("pages/create/components/create-composer.tsx", [['["agent", "Agent 模式", "Agent"], ', '']]);
}
