// Bundled into the pinned workbench by vendor-infinite-canvas.mjs. Only StarAI's
// reserved group uses this adapter. Upstream user channels keep their own scripts.
import { readImageBlob, imageToDataUrl } from "@workbench/services/image-storage";
import { readMediaBlob } from "@workbench/services/file-storage";
import { desktopRequest } from "@workbench/lib/canvas/desktop-runs";
import { toast } from "sonner";
const managed = call => call.groupId === "starai-desktop" && call.baseUrl === "pi-canvas://workbench/starai";

function request(payload, signal) {
  signal?.throwIfAborted();
  const desktop = desktopRequest(signal);
  const { port1, port2 } = new MessageChannel();
  const undo = desktop?.key && (payload.kind === "image" || payload.kind === "video");
  const notify = until => window.dispatchEvent(new CustomEvent("starai:undo-window", { detail: { nodeId: desktop.key.nodeId, until } }));
  if (undo) notify(Date.now() + 5_000);
  if (desktop?.key) payload.desktopRun = desktop.key;
  return new Promise((resolve, reject) => {
    function close() {
      signal?.removeEventListener("abort", abort);
      port1.close();
      if (undo) notify(0);
    }
    function abort() {
      port1.postMessage("cancel");
      close();
      reject(signal.reason);
    }
    signal?.addEventListener("abort", abort, { once: true });
    port1.onmessage = ({ data }) => {
      close();
      if (data.result?.cancelled) {
        const cancelled = () => reject(new DOMException("task-stop", "AbortError"));
        if (desktop && !signal.aborted) desktop.stop().then(cancelled, cancelled);
        else cancelled();
      } else if (data.error) {
        toast.error(data.error);
        reject(new Error(data.error));
      } else resolve(data.result);
    };
    parent.postMessage({ type: "starai:generate", payload }, "*", [port2]);
  });
}

async function references(inputs, kind, signal) {
  const files = [];
  for (const item of inputs ?? []) {
    const blob = await (kind === "image" ? readImageBlob : readMediaBlob)(item.storageKey, item.url || item.dataUrl, { signal });
    signal?.throwIfAborted();
    files.push({ type: blob.type, bytes: new Uint8Array(await blob.arrayBuffer()) });
  }
  return files;
}

async function media(kind, input, options) {
  const { signal } = options ?? {};
  const { prompt, call, options: params } = input;
  const result = await request({
    kind, prompt, model: call.model, ratio: params.ratio, resolution: params.resolution,
    seconds: kind === "video" ? Number(params.seconds) : undefined,
    count: kind === "image" ? params.count : 1,
    images: await references(input.images, "image", signal),
    audio: await references(input.audios, "audio", signal),
    videos: await references(input.videos, "video", signal),
  }, signal);
  return result.files.map(file => new Blob([file.bytes], { type: file.mimeType }));
}

function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export function withStarAi(browser) {
  return {
    ...browser,
    async fetchText(config, protocol, url, init) {
      if (!managed(config)) return browser.fetchText(config, protocol, url, init);
      if (protocol !== "chat-completions" || typeof init?.body !== "string") throw new Error("Unsupported StarAI protocol");
      const result = await request({ kind: "text", model: config.model, body: JSON.parse(init.body) }, init.signal);
      return new Response(result.body, { headers: { "Content-Type": result.contentType } });
    },
    async generateText(input, options) {
      if (!managed(input.call)) return browser.generateText(input, options);
      const messages = await Promise.all(input.messages.map(async message => ({ ...message,
        content: typeof message.content === "string" ? message.content : await Promise.all(message.content.map(async part =>
          part.type === "image_url" ? { ...part, image_url: { url: await imageToDataUrl(part.image_url, { signal: options.signal }) } } : part)),
      })));
      const effort = input.call.reasoningEffort;
      const result = await request({ kind: "text", model: input.call.model, body: { messages, stream: false,
        ...(effort && effort !== "auto" && { reasoning_effort: effort }) } }, options.signal);
      const text = JSON.parse(result.body).choices?.[0]?.message?.content;
      if (typeof text !== "string") throw new Error("Missing StarAI text result");
      options.onEvent({ type: "text", text });
      return text;
    },
    async generateImages(input, options) {
      if (!managed(input.call)) return browser.generateImages(input, options);
      return Promise.all((await media("image", input, options)).map(dataUrl));
    },
    async createVideoTask(input, options) {
      if (!managed(input.call)) return browser.createVideoTask(input, options);
      const [blob] = await media("video", input, options);
      return { result: { blob, mimeType: blob.type } };
    },
    async generateAudio(input, options) {
      if (!managed(input.call)) return browser.generateAudio(input, options);
      const [blob] = await media("audio", input, options);
      return blob;
    },
  };
}
