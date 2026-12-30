// Only the main process holds the CLI's authenticated MCP client.
export async function exerciseWorkbench(wc, mcp) {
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
  const input = (field, value) => evaluate(`(() => {
    const textarea = document.querySelector('${field}');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, '${value}');
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true }));
  })()`);
  try {
    await wait(create, "No workbench library");
    if (await evaluate("Boolean(window.piDesktop || window.require || window.process)")) throw Error("Native APIs exposed to guest");
    await wait(`${config}?.textModel`, "No channel selection");
    const prefs = await evaluate(config);
    for (const [key, expected] of Object.entries({ textModel: "gpt-6.3-astra", imageModel: "gpt-image-2.6-sunburst",
      videoModel: "minimax-h3", audioModel: "starai-doubao-seed-audio-1-5-reference" })) {
      if (prefs[key] !== `starai-desktop::${expected}`) throw Error(`Wrong ${key}: ${prefs[key]}`);
    }
    await evaluate(`${create}.click()`);
    await wait(toolbar, "No editor toolbar");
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
    const catalog = await capture("turn-1", "/a", [{ name: "mcp_other_search" }]);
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
    await wait(`document.body.innerText.includes('已保存')`, "MCP edit not saved");
    const original = guest().url;
    await evaluate(`location.assign('/canvas')`);
    await until(() => guest()?.url.endsWith("/canvas"), "Library did not reopen");
    await wait(create, "Missing library on reload");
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
    await until(() => mcp.capture("a"), "No MCP target after reload");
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
