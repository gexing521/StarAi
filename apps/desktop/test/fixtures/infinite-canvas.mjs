// Only the main process holds the CLI's authenticated MCP client.
export async function exerciseWorkbench(wc, mcp, scratch) {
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
    await wait(create, "No workbench library");
    await checkTheme("light");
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
    for (const [key, expected] of Object.entries({ textModel: "gpt-6.3-astra", imageModel: "gpt-image-2.6-sunburst",
      videoModel: "minimax-h3", audioModel: "starai-doubao-seed-audio-1-5-reference" })) {
      if (prefs[key] !== `starai-desktop::${expected}`) throw Error(`Wrong ${key}: ${prefs[key]}`);
    }
    await evaluate(`${create}.click()`);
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
    if (await evaluate(`Boolean(document.querySelector('.agent-chat-input') || window.canvasView)`)) throw Error("Duplicate Agent or exposed preload");
    const capture = await until(() => mcp.capture("a"), "No MCP editor target");
    if (mcp.capture("b") || await capture("mismatch", "/b")) throw Error("Wrong session or project admitted");
    const catalog = await capture("turn-1", "/a", [{ name: "mcp_other_search" }], { dataDir: join(scratch, "../..") });
    if (catalog?.pluginTools.length !== 14 || !catalog.mcpServerIds.includes("0canvas")) throw Error("Missing MCP catalog");
    const call = async (name, args = {}, turnId = "turn-1") => {
      const result = await mcp.call({ sessionId: "a", mode: "agent", turnId, toolName: "mcp_0canvas_" + name, args }, "/a", () => true);
      return JSON.parse(result.content[0].text);
    };
    const denied = async operation => {
      try { await operation; } catch { return; }
      throw Error("Stale canvas operation admitted");
    };
    const state = await call("canvas_get_state");
    if (!guest().url.endsWith("/" + state.projectId)) throw Error("Wrong MCP target");
    await denied(call("canvas_get_state", { projectId: "another" }));
    await denied(call("canvas_get_state", {}, "other-turn"));
    const text = "MCP-visible-note";
    const { createdNodeIds: ids } = await call("canvas_create_text_nodes", { items: [{ text }] });
    await wait(`document.body.innerText.includes('${text}')`, "MCP edit did not render");
    await call("canvas_apply_ops", { ops: [{ type: "select_nodes", ids }] });
    const boardColor = `getComputedStyle(document.querySelector('main.isolate')).backgroundColor`;
    const lightBoard = await evaluate(boardColor);
    await checkTheme("dark");
    await wait(`${boardColor} !== '${lightBoard}'`, "Active editor did not recolor");
    const selected = await call("canvas_get_state", { selectedOnly: true });
    if (selected.nodes[0]?.id !== ids[0]) throw Error("Selection mismatch");
    const flow = await call("canvas_create_generation_flow", { mode: "image", prompt: "offline image", autoRun: true });
    if (!flow.submittedNodeIds?.length) throw Error("Generation was not submitted");
    await until(() => wc.executeJavaScript("window.generated === true"), "StarAI generation did not reach the desktop");
    await until(async () => {
      const status = await call("generation_get_status", { scope: "canvas", nodeIds: flow.submittedNodeIds });
      if (status.summary.failed) throw Error("StarAI fixture generation failed");
      return status.summary.succeeded === 1;
    }, "Offline generation did not complete");
    const originalNode = flow.submittedNodeIds[0];
    const exported = await call("canvas_get_nodes", { ids: [originalNode], exportMedia: true });
    const localPath = exported.localPath;
    const fs = require("node:fs/promises");
    if (!localPath || !localPath.startsWith(await fs.realpath(scratch))) throw Error("No original media in session scratch");
    const edited = join(scratch, "edited.png");
    await fs.writeFile(edited, Buffer.from(await evaluate(`(() => { const c = document.createElement('canvas'); c.width=48; c.height=32; c.getContext('2d').fillRect(0,0,48,32); return c.toDataURL().split(',')[1]; })()`), "base64"));
    await denied(call("canvas_insert_media", { localPath: edited, assetId: "invalid" }));
    const placed = await call("canvas_insert_media", { localPath: edited, title: "Edited frame" });
    if (!placed.nodeId || !placed.assetId || placed.nodeId === originalNode) throw Error("Edited file not registered and inserted");
    const inventory = await call("assets_list", { ids: [placed.assetId] });
    if (inventory.items[0]?.title !== "Edited frame") throw Error("Missing asset");
    const copy = await call("canvas_get_nodes", { ids: [placed.nodeId], exportMedia: true });
    if (!(await fs.readFile(edited)).equals(await fs.readFile(copy.localPath))) throw Error("Original bytes lost on transfer");
    if (copy.nodes[0].metadata.naturalWidth !== 48 || copy.nodes[0].metadata.naturalHeight !== 32) throw Error("Wrong edit dimensions");
    const wav = Buffer.alloc(1644);
    wav.write("RIFF"); wav.writeUInt32LE(1636,4); wav.write("WAVEfmt ",8); wav.writeUInt32LE(16,16);
    wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22); wav.writeUInt32LE(8000,24); wav.writeUInt32LE(16000,28);
    wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34); wav.write("data",36); wav.writeUInt32LE(1600,40);
    await fs.writeFile(join(scratch,"mix.wav"),wav);
    const mix = await call("canvas_insert_media", { localPath: join(scratch,"mix.wav"), title: "Final mix" });
    if (mix.nodeType !== "audio" || !mix.assetId) throw Error("No audio delivery");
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
    const clip = join(scratch, "final.webm");
    await fs.writeFile(clip, Buffer.from(video));
    const cut = await call("canvas_insert_media", { localPath: clip, title: "Final cut" });
    if (cut.nodeType !== "video" || !cut.assetId) throw Error("No video delivery");
    const replay = await call("canvas_get_nodes", { ids: [cut.nodeId], exportMedia: true });
    if (!(await fs.readFile(replay.localPath)).equals(Buffer.from(video))) throw Error("Video changed on transfer");
    await wait(`document.body.innerText.includes('已保存')`, "MCP edit not saved");
    const original = guest().url;
    await evaluate(`location.assign('/canvas')`);
    await until(() => guest()?.url.endsWith("/canvas"), "Library did not reopen");
    await wait(create, "Missing library on reload");
    await checkTheme("dark");
    await evaluate(`${create}.click()`);
    await wait(toolbar, "Second project failed");
    await denied(call("canvas_create_text_nodes", { items: [{ text: "wrong-target" }] }));
    if (original === guest().url || await evaluate(`!!document.querySelector('[data-node-id]')`)) throw Error("Projects not isolated");
    await evaluate(`location.assign('/canvas')`);
    await until(() => guest()?.url.endsWith("/canvas"), "Could not return to library");
    const first = `[...document.querySelectorAll('button h2')].find(h => h.textContent === '无限画布 1')`;
    await wait(first, "Saved canvas missing");
    await evaluate(`${first}.click()`);
    await wait(`document.body.innerText.includes('local-canvas-note')`, "Reload lost the saved node");
    await wait(`document.body.innerText.includes('MCP-visible-note')`, "MCP write lost on reload");
    const restored = await until(() => mcp.capture("a"), "No MCP target after reload");
    await restored("turn-2", "/a");
    const persisted = await call("canvas_get_nodes", { ids: [originalNode, placed.nodeId, mix.nodeId, cut.nodeId] }, "turn-2");
    if (persisted.nodes.length !== 4) throw Error("Lost a source or processed node on reload");
    await wc.executeJavaScript(`document.querySelector('.close-canvas').click()`);
    await until(async () => !mcp.capture("a") && await wc.executeJavaScript(`document.querySelector('.infinite-canvas').hidden`), "Closing did not revoke access");
    await wc.executeJavaScript(`document.querySelector('[data-nav="drama"]').click()`);
    await until(() => mcp.capture("a"), "Reopening did not restore access");
    await denied(call("canvas_get_state"));
  } catch (error) {
    console.error(await evaluate("document.body.innerText.slice(-480)").catch(() => "No active guest"));
    throw error;
  }
  await wc.executeJavaScript("window.workbenchComplete()");
}
