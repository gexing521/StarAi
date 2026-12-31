// Only the main process holds the CLI's authenticated MCP client.
export async function exerciseWorkbench(wc, mcp, scratch, rows, generation) {
  async function until(read, label) {
    const limit = Date.now() + 8_000;
    do {
      const value = await read();
      if (value) return value;
      await wc.executeJavaScript("new Promise(resolve => requestAnimationFrame(() => resolve(true)))");
    } while (Date.now() < limit);
    throw new Error(label);
  }
  const stage = await until(() => wc.executeJavaScript('window.workbenchComplete ? "ready" : window.studioTest && document.body.innerText.startsWith("Error:") ? "failed" : ""'), "Canvas not mounted");
  if (stage !== "ready") return;
  const guest = () => wc.mainFrame.frames.find(frame => frame.url.startsWith("pi-canvas://workbench/"));
  const evaluate = code => guest().executeJavaScript(code);
  const wait = (code, label) => until(() => evaluate(`Boolean(${code})`), label);
  const create = `[...document.querySelectorAll('button')].find(button => button.textContent.trim() === '新建画布' && !button.disabled)`;
  const toolbar = `document.querySelector('[data-canvas-action="create:text"]')`;
  const config = `JSON.parse(localStorage.getItem('infinite-canvas-v1:ai_config_store'))?.state?.config`;
  const checkTheme = async (scheme, preference = scheme) => {
    await wc.executeJavaScript(`window.setFixtureTheme('${preference}')`);
    await until(() => wc.executeJavaScript(`document.documentElement.dataset.theme === '${scheme}'`), "Shell theme not applied");
    await wait(`document.documentElement.classList.contains('dark') === ${scheme === "dark"} && getComputedStyle(document.documentElement).colorScheme === '${scheme}'`,
      `Workbench did not follow ${preference} (${scheme})`);
    if (await evaluate(`!!document.querySelector('[aria-label="切换到浅色主题"],[aria-label="切换到深色主题"]')`)) throw Error("Duplicate theme switch");
  };
  const input = (field, value) => evaluate(`(() => {
    const textarea = document.querySelector('${field}');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, '${value}');
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true }));
  })()`);
  try {
    const chat = "board-chat-1";
    const host = code => wc.executeJavaScript(code);
    const connected = id => until(async () => mcp.capture(id) && await host(`window.activeChat() === '${id}' && !!document.querySelector('.canvas-status[data-connected=true]') && !!document.querySelector('.canvas-assistant .composer-input')`), `Not connected: ${id}`);
    await wait(create, "The library should be the first destination");
    if (rows.size !== 1 || mcp.capture("a") || await evaluate(`!!document.querySelector('button h2')`)) throw Error("Library adopted an ordinary chat or created a board");
    await checkTheme("light");
    await wait(`${config}?.videoModel === "starai-desktop::minimax-h3"`, "Missing default video model");
    if ((await evaluate(config)).quality !== "xhigh") throw Error("Fresh image quality must be Extra High");
    // Reopen an older profile with the former automatic quality and a custom resolution.
    await evaluate(`localStorage.setItem("infinite-canvas-v1:ai_config_store", JSON.stringify({
      version: 3, state: { config: { ...${config}, quality: "auto", imageScale: "4k" } }
    }))`);
    await evaluate(`localStorage.setItem('infinite-canvas-v1:theme_store', JSON.stringify({version:1, state:{baseTheme:'dark'}})); location.assign('/assets')`);
    await until(() => guest()?.url.endsWith("/assets"), "No asset page");
    await wait(`document.querySelector('.asset-toolbar-search')`, "Asset search missing");
    await checkTheme("light");
    const searchColor = `getComputedStyle(document.querySelector('.asset-toolbar-search')).backgroundColor`;
    const lightSearch = await evaluate(searchColor);
    await checkTheme("dark", "system");
    await wait(`${searchColor} !== '${lightSearch}'`, "Asset page did not recolor");
    nativeTheme.themeSource = "light";
    await checkTheme("light", "system");
    await wait(`${searchColor} === '${lightSearch}'`, "Asset page did not return to light");
    await evaluate(`location.assign('/canvas')`);
    await until(() => guest()?.url.endsWith("/canvas"), "No library after asset page");
    await wait(create, "No workbench after theme change");
    if (await evaluate("Boolean(window.piDesktop || window.require || window.process)")) throw Error("Native APIs exposed to guest");
    await wait(`${config}?.textModel`, "No channel selection");
    const prefs = await evaluate(config);
    if (prefs.quality !== "xhigh" || prefs.imageScale !== "4k") throw Error("Image preference migration failed");
    for (const [key, expected] of Object.entries({ textModel: "gpt-6.3-astra", imageModel: "gpt-image-2.6-sunburst",
      videoModel: "minimax-h3", audioModel: "starai-doubao-seed-audio-1-5-reference" })) {
      if (prefs[key] !== `starai-desktop::${expected}`) throw Error(`Wrong ${key}: ${prefs[key]}`);
    }
    await evaluate(`document.querySelector('[aria-label="配置"]').click()`);
    const preferences = `document.querySelector('[role="tab"][title="偏好设置"]')`;
    await wait(preferences, "Preferences missing");
    await evaluate(`${preferences}.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))`);
    await wait(`${preferences}?.getAttribute("aria-selected") === "true"`, "Preferences did not open");
    await wait(`document.querySelector('[aria-label="图片质量默认值"]')?.textContent.includes("极高")`, "Wrong quality in Preferences");
    await evaluate(`document.querySelector('button[id$="-videoModel"]').click()`);
    const otherVideo = `[...document.querySelectorAll('[aria-label="模型列表"] [role="option"]')].find(el => el.textContent.includes("live-video"))`;
    await wait(otherVideo, "The account's second video model is missing");
    if (await evaluate(`document.querySelector('[aria-label="模型列表"]').textContent.includes("minimax_h3_768p")`)) throw Error("Retired model listed");
    const models = generation.models;
    generation.models = ["minimax-h3"];
    await host("window.refreshVideoDirectory()");
    await wait(`!(${otherVideo})`, "A withdrawn model remained selectable");
    generation.models = models;
    await host("window.refreshVideoDirectory()");
    await wait(otherVideo, "Video choices were not refreshed");
    await evaluate(`${otherVideo}.click()`);
    await wait(`${config}.videoModel === "starai-desktop::live-video"`, "Video selection was not saved");
    await evaluate(`location.reload()`);
    await until(() => guest()?.executeJavaScript(`Boolean(${create} && !document.querySelector('[role="dialog"]'))`).catch(() => false), "Could not reload preferences");
    if ((await evaluate(config)).videoModel !== "starai-desktop::live-video") throw Error("Video selection lost on reload");
    await evaluate(`${create}.click()`);
    await connected(chat);
    const firstClient = await evaluate("window.canvasSocket.clientId");
    if (rows.get(chat).projectPath != null) throw Error("Board inherited an ordinary project");
    if (mcp.capture("a") || rows.size !== 2) throw Error("Ordinary chat adopted");
    if (!await host(`(() => { const f = document.querySelector('.infinite-canvas iframe').getBoundingClientRect();
      const a = document.querySelector('.canvas-assistant').getBoundingClientRect();
      return f.width > 530 && f.height > 650 && a.width >= 320 && f.right <= a.left + 1; })()`)) throw Error("Assistant overlaps editor");
    await host(`document.querySelector('.canvas-example').click()`);
    await until(() => host(`document.querySelector('.composer-input')?.textContent.includes('夏日海报')`), "Example not editable");
    await host(`window.checkChat()`);
    await host(`document.querySelector('.canvas-new-chat').click()`);
    await connected("board-chat-2");
    if (mcp.capture(chat) || rows.get(chat).canvasId !== rows.get("board-chat-2").canvasId ||
      await evaluate("window.canvasSocket.clientId") !== firstClient || await host(`document.querySelector('.composer-input')?.textContent.includes('夏日海报')`)) throw Error("New chat lost board or inherited draft");
    const historyTrigger = "document.querySelector('.canvas-history-trigger')";
    const history = async () => {
      await host(`${historyTrigger}.click()`);
      await until(() => host("!!document.querySelector('[data-canvas-session]')"), "History did not open");
      return host("Array.from(document.querySelectorAll('[data-canvas-session]'), row => row.dataset.canvasSession)");
    };
    const selectChat = async (id) => {
      const ids = await history();
      if (ids.length !== 2 || !ids.includes(id)) throw Error("History not restored");
      await host(`document.querySelector('[data-canvas-session="${id}"]').click()`);
      await connected(id);
      if (await host("!!document.querySelector('[data-canvas-session]')")) throw Error("History did not close");
    };
    await selectChat(chat);
    await wait(toolbar, "No editor toolbar");
    await checkTheme("light");
    const appearance = `document.querySelector('[data-canvas-action="builtin:appearance"]')`;
    await evaluate(`${appearance}.click()`);
    await wait(`document.querySelector('[aria-label="网格样式"]') && document.querySelector('[aria-label="图片信息"]')`, "Lost board controls");
    await checkTheme("light");
    await evaluate(`${appearance}.click()`);
    await evaluate(`${toolbar}.click()`);
    const placeholder = `[...document.querySelectorAll('[data-node-id] div')].find(el => !el.children.length && el.textContent === '双击编辑文字')`;
    await wait(placeholder, "No text node");
    await evaluate(`${placeholder}.dispatchEvent(new MouseEvent('dblclick', { bubbles:true }))`);
    await wait(`document.querySelector('[data-node-id] textarea')`, "Node did not enter edit mode");
    await input("[data-node-id] textarea", "local-canvas-note");
    await wait(`document.querySelector('[data-node-id] textarea')?.value === 'local-canvas-note'`, "Text was not accepted");
    await evaluate(`document.querySelector('[data-node-id] textarea').dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))`);
    await wait(`document.body.innerText.includes('local-canvas-note')`, "Node edit lost");
    if (await evaluate(`Boolean(document.querySelector('.agent-chat-input') || window.canvasBridge)`)) throw Error("Duplicate Agent or exposed preload");
    const capture = await until(() => mcp.capture(chat), "No MCP editor target");
    if (mcp.capture("b") || await capture("mismatch", "/b")) throw Error("Wrong session or project admitted");
    const catalog = await capture("turn-1", undefined, [{ name: "mcp_other_search" }], { dataDir: join(scratch, "../..") });
    if (catalog?.pluginTools.length !== 14 || !catalog.mcpServerIds.includes("0canvas")) throw Error("Missing MCP catalog");
    let activeTurn = "turn-1";
    const call = async (name, args = {}, turnId = activeTurn) => {
      const result = await mcp.call({ sessionId: chat, mode: "agent", turnId, toolName: "mcp_0canvas_" + name, args }, null, () => true);
      return JSON.parse(result.content[0].text);
    };
    const denied = async operation => {
      try { await operation; } catch { return; }
      throw Error("Stale canvas operation admitted");
    };
    const state = await call("canvas_get_state", { projectId: null, selectedOnly: null });
    if (!guest().url.endsWith("/" + state.projectId)) throw Error("Wrong MCP target");
    const providerState = await call("canvas_get_state", {
      projectId: "", groupId: "", ids: [], types: [], keyword: "", includeConnections: false, selectedOnly: false, offset: 0,
    });
    if (providerState.projectId !== state.projectId || !providerState.nodes.length ||
      providerState.nodes[0]?.id !== state.nodes[0]?.id) throw Error("Empty optional arguments hid the current canvas");
    await denied(host('window.canvasBridge.view({projectPath: "/b"})'));
    await denied(call("canvas_get_state", { projectId: "another" }));
    await denied(call("canvas_get_state", {}, "other-turn"));
    const text = "MCP-visible-note";
    const catalogVideos = await call("canvas_list_models", { capability: "video" });
    if (catalogVideos.models.find(model => model.selected)?.id !== "starai-desktop::live-video") throw Error("Agent did not see the selected model");
    const { createdNodeIds: ids } = await call("canvas_create_text_nodes", { items: [{ text }] });
    await wait(`document.body.innerText.includes('${text}')`, "MCP edit did not render");
    await call("canvas_apply_ops", { ops: [{ type: "select_nodes", ids }] });
    const boardColor = `getComputedStyle(document.querySelector('main.isolate')).backgroundColor`;
    const lightBoard = await evaluate(boardColor);
    await checkTheme("dark");
    await wait(`${boardColor} !== '${lightBoard}'`, "Active editor did not recolor");
    const selected = await call("canvas_get_state", { selectedOnly: true });
    if (selected.nodes[0]?.id !== ids[0]) throw Error("Selection mismatch");
    const createFlow = mode => call("canvas_create_generation_flow", { mode, prompt: "offline " + mode, autoRun: true });
    const showNode = async flow => {
      const { x, y } = flow.nodes[0].position;
      await call("canvas_apply_ops", { ops: [
        { type: "set_viewport", viewport: { x: 118 - x, y: 140 - y, k: 1 } },
        { type: "select_nodes", ids: flow.submittedNodeIds },
      ] });
    };
    const withdrawal = async flow => {
      if (flow.desktopRuns || !flow.submittedNodeIds?.length) throw Error("Missing or exposed generation receipts");
      const button = `document.querySelector('[data-starai-cancel="${flow.submittedNodeIds[0]}"][aria-label="撤回提交"]')`;
      await wait(`${button} && /[1-5]/.test(${button}.textContent)`, "Missing withdrawal countdown");
      return button;
    };
    const withdraw = async mode => {
      const flow = await createFlow(mode);
      await showNode(flow);
      const button = await withdrawal(flow);
      await wait(`document.querySelector('[data-node-id="${flow.submittedNodeIds[0]}"]')?.innerText.includes("待提交")`,
        "A pending request must not appear to be generating");
      if (!await evaluate(`(() => { const b = ${button}, r = b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()`)) throw Error("Inaccessible withdrawal button");
      const waiting = call("generation_get_status", { scope: "canvas", nodeIds: flow.submittedNodeIds });
      await evaluate(`${button}.click()`);
      await wait(`!${button}`, "Withdrawal did not clear the " + mode + " indicator");
      const status = await waiting;
      if (status.summary.cancelled !== 1) throw Error("Wrong cancellation state: " + JSON.stringify(status));
      if (generation.requests.length || generation.submitted.length) throw Error("Withdrawal reached the desktop generator");
    };
    await withdraw("image");
    await withdraw("video");
    const video = await evaluate(`(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 48;
      const source = canvas.captureStream(24);
      const recorder = new MediaRecorder(source, { mimeType: 'video/webm;codecs=vp8' });
      const data = new Promise(resolve => { recorder.ondataavailable = e => resolve(e.data); });
      recorder.start();
      const ctx = canvas.getContext('2d');
      for (let i = 0; i < 20; i++) {
        ctx.fillRect(i * 2, 0, 3, 24);
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      recorder.stop(); source.getTracks().forEach(track => track.stop());
      return Array.from(new Uint8Array(await (await data).arrayBuffer()));
    })()`);
    generation.video = Buffer.from(video);
    const started = {};
    const flows = [];
    for (const mode of ["image", "video"]) {
      started[mode] = Date.now();
      const flow = await createFlow(mode);
      await withdrawal(flow);
      flows.push(flow);
    }
    // Leave during the withdrawal window. The same Agent must keep its editor
    // through delayed submission, a background write and foreground reattachment.
    await host(`window.setBoardRunning('${chat}', true); document.querySelector('.close-canvas').click()`);
    await until(async () => !mcp.capture(chat) && await host(`window.activeChat() === 'a' && !document.querySelector('.canvas-assistant')`),
      "Background editor still accepts new prompts");
    await denied(call("canvas_get_state", {}, "other-turn"));
    if (mcp.preparePrompt(chat)) throw Error("A hidden editor admitted another prompt");
    const manualImage = { kind: "image", model: "gpt-image-2.6-sunburst", prompt: "manual" };
    const request = payload => evaluate(`new Promise(resolve => {
      const {port1, port2} = new MessageChannel();
      port1.onmessage = ({data}) => { port1.close(); resolve(data); };
      parent.postMessage({type:"starai:generate", payload:${JSON.stringify(payload)}}, "*", [port2]);
    })`);
    if (!(await request(manualImage)).error || generation.requests.length || generation.dialogs) {
      throw Error("Manual background generation was allowed");
    }
    await host('window.switchWorkspace("b")');
    const background = await call("canvas_create_text_nodes", { items: [{ text: "background-shot" }] });
    if (!background.createdNodeIds?.length) throw Error("Background edit failed");
    await until(() => generation.submitted.length >= 2, "Image and video did not reach StarAI");
    if (generation.requests.length !== 2 || generation.submitted.slice().sort().join() !== "image,video" ||
        generation.requests.some(({ kind, at }) => at - started[kind] < 4_950)) throw Error("Missing or premature submission");
    await host(`document.querySelector('[data-nav="drama"]').click()`);
    await connected(chat);
    if (await evaluate("window.canvasSocket.clientId") !== firstClient ||
        !(await call("canvas_get_nodes", { ids: background.createdNodeIds })).nodes.length) {
      throw Error("Reopening replaced the original editor or turn");
    }
    await host(`window.setBoardRunning('${chat}', false)`);
    await host('window.checkWorkspace("/b")');
    for (const flow of flows) {
      await showNode(flow);
      const node = `document.querySelector('[data-node-id="${flow.submittedNodeIds[0]}"]')`;
      await wait(`${node}?.innerText.includes("生成中") && !document.querySelector('[data-starai-cancel]') &&
        !document.querySelector('[aria-label="停止生成"],[aria-label="取消生成"]')`, "Submitted generation is missing or still cancellable");
    }
    // Keep both providers in flight while exercising late IPC and Agent turn cancellation.
    for (const { id } of generation.requests) await host(`window.canvasBridge.cancel(${JSON.stringify(id)})`);
    if (generation.aborted.length) throw Error("Late IPC cancellation aborted a submitted job");
    mcp.cancel(chat);
    if (generation.aborted.length) throw Error("Stopping the Agent aborted a submitted job");
    await host(`document.querySelector('[data-nav="plugins"]').click()`);
    await until(async () => !mcp.capture(chat) && await host(`!document.querySelector('.canvas-assistant')`),
      "Plugin navigation left the composer bound");
    generation.results.resolve();
    await wait(`!document.body.textContent.includes('生成中')`, "Background results did not settle");
    await host(`document.querySelector('[data-nav="drama"]').click()`);
    await connected(chat);
    if (await evaluate("window.canvasSocket.clientId") !== firstClient) throw Error("Lost the submitted media owner");
    const next = await until(() => mcp.capture(chat), "No editor after stopping the Agent");
    activeTurn = "after-submit";
    await next(activeTurn, undefined, [], { dataDir: join(scratch, "../..") });
    const nodeIds = flows.flatMap(flow => flow.submittedNodeIds);
    await until(async () => {
      const { nodes } = await call("canvas_get_nodes", { ids: nodeIds });
      return nodes.length === 2 && nodes.every(node => node.metadata?.status === "success");
    }, "Image and video were not written back after stopping the Agent");
    const status = await call("generation_get_status", { scope: "canvas", nodeIds });
    if (status.summary.succeeded !== 2 || generation.dialogs || generation.aborted.length) {
      throw Error("Unexpected Agent generation: " + JSON.stringify({ status, aborted: generation.aborted }));
    }
    const [originalNode, videoNode] = nodeIds;
    const generated = await call("canvas_get_nodes", { ids: nodeIds });
    if (generated.nodes.find(node => node.id === originalNode)?.metadata.quality !== "xhigh" ||
      generated.nodes.find(node => node.id === videoNode)?.metadata.model !== "starai-desktop::live-video") {
      throw Error("Generated nodes did not inherit preferences");
    }
    await showNode(flows[0]);
    const generate = `document.querySelector('button[aria-label="生成"]:not(:disabled)')`;
    await wait(generate, "Missing manual Generate action");
    await evaluate(`${generate}.focus()`);
    if (!(await request({ ...manualImage, agent: true, confirm: true })).error || generation.requests.length !== 2) {
      throw Error("Guest flags replaced manual input");
    }
    const manualRun = async (kind, nodeId) => {
      const before = generation.submitted.length;
      await guest().executeJavaScript(`${generate}.focus(); ${generate}.click()`, true);
      await until(() => generation.dialogs || generation.submitted.length > before, "Manual " + kind + " was not submitted");
      if (generation.dialogs || generation.submitted[before] !== kind) throw Error("Unexpected manual " + kind + " generation");
      await until(async () => {
        const { nodes } = await call("canvas_get_nodes", { ids: [nodeId] });
        return nodes[0]?.metadata?.status === "success";
      }, "Manual " + kind + " did not complete");
    };
    await manualRun("image", originalNode);
    await showNode(flows[1]);
    // Selecting through MCP moves the viewport. Clicking the node opens its prompt bar.
    const videoElement = `document.querySelector('[data-node-id="${videoNode}"] video')`;
    await wait(videoElement, "Missing video preview");
    await evaluate(`${videoElement}.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
    await evaluate(`window.dispatchEvent(new MouseEvent("mouseup"))`);
    await wait(`${generate} && document.body.innerText.includes("offline video")`, "Missing manual video action");
    await manualRun("video", videoNode);
    const stale = await request({ ...manualImage, desktopRun: { id: crypto.randomUUID(), nodeId: originalNode, slot: "" } });
    if (!stale.result?.cancelled || generation.dialogs || generation.submitted.length !== 4) {
      throw Error("A stale Agent request fell back to manual generation");
    }
    await call("canvas_apply_ops", { ops: [{ type: "set_viewport", viewport: state.viewport }] });
    const exported = await call("canvas_get_nodes", { ids: [originalNode], exportMedia: true });
    const localPath = exported.localPath;
    const fs = require("node:fs/promises");
    if (!localPath || !localPath.startsWith(await fs.realpath(scratch))) throw Error("No original media in session scratch");
    const originalBytes = await fs.readFile(localPath);
    const resultClip = await call("canvas_get_nodes", { ids: [videoNode], exportMedia: true });
    if (!(await fs.readFile(resultClip.localPath)).equals(generation.video)) throw Error("Generated video bytes lost");
    const rerun = await call("canvas_apply_ops", { ops: [{ type: "run_generation", nodeId: originalNode, mode: "image", prompt: "rerun" }] });
    if (rerun.desktopRuns || rerun.submittedNodeIds[0] !== originalNode) throw Error("Missing or exposed rerun receipt");
    const undo = await withdrawal(rerun);
    await evaluate(`${undo}.click()`);
    const cancelled = await call("generation_get_status", { scope: "canvas", nodeIds: [originalNode] });
    if (cancelled.summary.cancelled !== 1 || generation.dialogs || generation.submitted.length !== 4 ||
        generation.aborted.length) throw Error("Image rerun was not withdrawn before submission");
    const kept = await call("canvas_get_nodes", { ids: [originalNode], exportMedia: true });
    if (!(await fs.readFile(kept.localPath)).equals(originalBytes)) throw Error("Cancelling a rerun lost the original image");
    const edited = join(scratch, "edited.png");
    await fs.writeFile(edited, Buffer.from(await evaluate(`(() => { const c = document.createElement('canvas'); c.width=48; c.height=32; c.getContext('2d').fillRect(0,0,48,32); return c.toDataURL().split(',')[1]; })()`), "base64"));
    await denied(call("canvas_insert_media", { localPath: edited, assetId: "invalid" }));
    const placed = await call("canvas_insert_media", { localPath: edited, title: "Edited frame", assetId: null, storageKey: null });
    if (!placed.nodeId || !placed.assetId || placed.nodeId === originalNode) throw Error("Edited file not registered and inserted");
    const inventory = await call("assets_list", { ids: [placed.assetId] });
    if (inventory.items[0]?.title !== "Edited frame") throw Error("Missing asset");
    const copy = await call("canvas_get_nodes", { ids: [placed.nodeId], exportMedia: true });
    if (!(await fs.readFile(edited)).equals(await fs.readFile(copy.localPath))) throw Error("Original bytes lost on transfer");
    if (copy.nodes[0].metadata.naturalWidth !== 48 || copy.nodes[0].metadata.naturalHeight !== 32) throw Error("Wrong edit dimensions");
    // Reproduce the fan-out from a single character reference without starting paid jobs.
    const source = copy.nodes[0];
    const { viewport } = await call("canvas_get_state", { ids: [source.id] });
    const drafts = [];
    for (const prompt of ["wide", "medium", "close"]) {
      const draft = await call("canvas_create_generation_flow", {
        mode: "image", prompt, referenceNodeIds: [source.id], autoRun: false,
      });
      if (draft.submittedNodeIds || draft.addedConnections?.[0]?.fromNodeId !== source.id) throw Error("Wrong draft operation");
      drafts.push(draft.nodes.find(node => node.id === draft.createdNodeIds[0]));
    }
    const [firstShot, secondShot, thirdShot] = drafts;
    if (firstShot.position.x <= source.position.x + source.width ||
      drafts.some(node => node.position.x !== firstShot.position.x) ||
      secondShot.position.y <= firstShot.position.y + firstShot.height ||
      thirdShot.position.y - secondShot.position.y !== secondShot.position.y - firstShot.position.y) {
      throw Error("Shots should form a single evenly spaced column to the right of their reference");
    }
    const motions = await call("canvas_apply_ops", { ops: drafts.flatMap((shot, index) => [
      { type: "add_node", id: "motion-" + index, nodeType: "video" },
      { type: "connect_nodes", fromNodeId: shot.id, toNodeId: "motion-" + index },
      { type: "connect_nodes", fromNodeId: source.id, toNodeId: "motion-" + index },
    ]) });
    for (const [index, shot] of drafts.entries()) {
      const motion = motions.nodes.find(node => node.id === "motion-" + index);
      if (motion.position.x <= shot.position.x + shot.width ||
        motion.position.y + motion.height / 2 !== shot.position.y + shot.height / 2) throw Error("Video lost its shot row");
    }
    const notes = await call("canvas_create_text_nodes", { items: [{ text: "brief", width: 450 }, { text: "script" }] });
    const [brief, script] = notes.createdNodeIds.map(id => notes.nodes.find(node => node.id === id));
    if (script.position.x <= brief.position.x + brief.width || brief.position.y !== script.position.y) throw Error("Notes did not form a row");
    const explicit = await call("canvas_create_generation_flow", {
      mode: "image", prompt: "pinned", referenceNodeIds: [source.id], x: 0, y: -4000, autoRun: false,
    });
    const pinned = explicit.nodes.find(node => node.id === explicit.createdNodeIds[0]);
    if (pinned.position.x !== 0 || pinned.position.y !== -4000) throw Error("Explicit placement was overridden");
    const layout = await call("canvas_get_state", { ids: [source.id, ...drafts.map(node => node.id)] });
    if (["x", "y", "k"].some(key => layout.viewport[key] !== viewport[key])) throw Error("Layout changed the viewport");
    for (const original of [source, ...drafts]) {
      const current = layout.nodes.find(node => node.id === original.id);
      if (current.position.x !== original.position.x || current.position.y !== original.position.y) throw Error("A later addition moved an earlier node");
    }
    if (generation.submitted.length !== 4 || generation.dialogs) throw Error("Arranging drafts submitted a generation");
    const wav = Buffer.alloc(1644);
    wav.write("RIFF"); wav.writeUInt32LE(1636,4); wav.write("WAVEfmt ",8); wav.writeUInt32LE(16,16);
    wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22); wav.writeUInt32LE(8000,24); wav.writeUInt32LE(16000,28);
    wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34); wav.write("data",36); wav.writeUInt32LE(1600,40);
    await fs.writeFile(join(scratch,"mix.wav"),wav);
    const mix = await call("canvas_insert_media", { localPath: join(scratch,"mix.wav"), title: "Final mix" });
    if (mix.nodeType !== "audio" || !mix.assetId) throw Error("No audio delivery");
    const clip = join(scratch, "final.webm");
    await fs.writeFile(clip, Buffer.from(video));
    const cut = await call("canvas_insert_media", { localPath: clip, title: "Final cut" });
    if (cut.nodeType !== "video" || !cut.assetId) throw Error("No video delivery");
    const replay = await call("canvas_get_nodes", { ids: [cut.nodeId], exportMedia: true });
    if (!(await fs.readFile(replay.localPath)).equals(Buffer.from(video))) throw Error("Video changed on transfer");
    await wait(`document.body.innerText.includes('已保存')`, "MCP edit not saved");
    const original = guest().url;
    await evaluate(`document.querySelector('[aria-label="打开画布菜单"]').click()`);
    const library = `[...document.querySelectorAll('[aria-label="画布菜单"] button')].find(button => button.textContent.includes('我的画布'))`;
    await wait(library, "Missing My canvases menu action");
    await evaluate(`${library}.click()`);
    await until(async () => guest()?.url.endsWith("/canvas") && !mcp.capture(chat) && await host(`!document.querySelector('.canvas-assistant')`), "Library did not revoke the editor");
    await wait(create, "Missing library on reload");
    await checkTheme("dark");
    await evaluate(`${create}.click()`);
    await wait(toolbar, "Second project failed");
    await denied(call("canvas_create_text_nodes", { items: [{ text: "wrong-target" }] }));
    if (original === guest().url || await evaluate(`!!document.querySelector('[data-node-id]')`)) throw Error("Projects not isolated");
    await connected("board-chat-3");
    if ((await history()).join() !== "board-chat-3" || mcp.capture(chat)) throw Error("Cross-board history");
    await host(`${historyTrigger}.click()`);
    const attempt = id => host(`window.canvasBridge.bind({ entry: document.querySelector('.infinite-canvas iframe').name,
      canvasId: '${rows.get("board-chat-3").canvasId}', sessionId: '${id}' })`);
    if (await attempt("a") || await attempt(chat) || mcp.capture("a") || mcp.capture(chat)) throw Error("Main accepted wrong owner");
    await evaluate(`location.assign('/canvas')`);
    await until(() => guest()?.url.endsWith("/canvas"), "Could not return to library");
    const first = `[...document.querySelectorAll('button h2')].find(h => h.textContent === '无限画布 1')`;
    await wait(first, "Saved canvas missing");
    if (mcp.capture("board-chat-3") || await evaluate(`document.querySelectorAll('button h2').length`) !== 2) throw Error("Expected two independent boards");
    await evaluate(`${first}.click()`);
    await wait(`document.body.innerText.includes('local-canvas-note')`, "Reload lost the saved node");
    await wait(`document.body.innerText.includes('MCP-visible-note')`, "MCP write lost on reload");
    await connected("board-chat-2");
    if (rows.size !== 4) throw Error("Opening the board duplicated a chat");
    await selectChat(chat);
    const restored = await until(() => mcp.capture(chat), "No MCP target after reload");
    await restored("turn-2", undefined);
    const persisted = await call("canvas_get_nodes", { ids: [originalNode, placed.nodeId, mix.nodeId, cut.nodeId] }, "turn-2");
    if (persisted.nodes.length !== 4) throw Error("Lost a source or processed node on reload");
    await wc.executeJavaScript(`document.querySelector('.close-canvas').click()`);
    await until(async () => !mcp.capture(chat) && await host(`window.activeChat() === 'b' && !document.querySelector('.canvas-assistant')`), "Closing did not restore the ordinary chat");
    await denied(call("canvas_get_state", {}, "turn-2"));
    await host("window.switchWorkspace(null)");
    await host(`document.querySelector('[data-nav="drama"]').click()`);
    await until(() => guest()?.url.includes('/canvas?entry='), "Reopening did not show the library");
    await wait(first, "Original board missing on reopen");
    if (mcp.capture(chat) || rows.size !== 4 || await host(`!!document.querySelector('.composer-input')`)) throw Error("Library reconnected a chat");
    await evaluate(`${first}.click()`);
    await connected("board-chat-2");
    await host("window.checkWorkspace(null)");
    await host("document.querySelector('.close-canvas').click()");
    await until(() => host("!document.querySelector('.canvas-assistant')"), "Temporary view not restored");
    await host(`window.switchWorkspace("a"); document.querySelector('[data-nav="drama"]').click()`);
    await until(() => guest()?.url.includes('/canvas?entry='), "Missing library in first project");
    await wait(first, "Board missing after returning to first project");
    await evaluate(`${first}.click()`);
    await connected("board-chat-2");
    await host('window.checkWorkspace("/a")');
    const originalClient = await evaluate("window.canvasSocket.clientId");
    await host("window.checkDeleteChat()");
    await connected("board-chat-4");
    if (mcp.capture(chat) || mcp.capture("board-chat-2") || originalClient !== await evaluate("window.canvasSocket.clientId") ||
      !(await evaluate(`document.body.innerText.includes('MCP-visible-note')`))) throw Error("Deleting chats disturbed the editor");

  } catch (error) {
    console.error(await wc.executeJavaScript("document.body.innerText.slice(0, 620)"));
    console.error(guest()?.url, await guest()?.executeJavaScript("document.querySelector('#root')?.innerText.slice(-480)").catch(() => "No active guest"));
    throw error;
  }
  await wc.executeJavaScript("window.workbenchComplete()");
}
