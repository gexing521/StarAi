// Run in the isolated Electron fixture's main process, without a renderer test bridge.
export async function exerciseWorkbench(wc) {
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
    await wait(`document.querySelector('.agent-chat-input')`, "No workbench assistant");
    await input(".agent-chat-input", "hello");
    await wait(`document.querySelector('[aria-label="发送消息"]:enabled')`, "Chat unavailable");
    await evaluate(`document.querySelector('[aria-label="发送消息"]').click()`);
    await wait(`document.body.innerText.includes('offline-reply')`, "StarAI reply missing");
    const original = guest().url;
    await evaluate(`location.assign('/canvas')`);
    await until(() => guest()?.url.endsWith("/canvas"), "Library did not reopen");
    await wait(create, "Missing library on reload");
    await evaluate(`${create}.click()`);
    await wait(toolbar, "Second project failed");
    if (original === guest().url || await evaluate(`!!document.querySelector('[data-node-id]')`)) throw Error("Projects not isolated");
    await evaluate(`location.assign('/canvas')`);
    await until(() => guest()?.url.endsWith("/canvas"), "Could not return to library");
    const first = `[...document.querySelectorAll('button h2')].find(h => h.textContent === '无限画布 1')`;
    await wait(first, "Saved canvas missing");
    await evaluate(`${first}.click()`);
    await wait(`document.body.innerText.includes('local-canvas-note')`, "Reload lost the saved node");
  } catch (error) {
    console.error(await evaluate("document.body.innerText.slice(-480)").catch(() => "No active guest"));
    throw error;
  }
  await wc.executeJavaScript("window.workbenchComplete()");
}
