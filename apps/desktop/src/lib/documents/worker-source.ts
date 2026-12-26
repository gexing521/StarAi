import type { PreviewSource } from "./range-source";

export type WorkerSource = { size: number; port: MessagePort };
type ReadRequest = { id: number; offset: number; length: number };

/** Expose only the already-open document to its parser, without a path or IPC access. */
export function sendDocumentSource(worker: Worker, format: string, source: PreviewSource) {
  const { port1, port2 } = new MessageChannel();
  let active = true;
  port1.onmessage = async ({ data }: MessageEvent<ReadRequest>) => {
    const { id, offset, length } = data;
    try {
      const bytes = await source.read(offset, length);
      if (active) port1.postMessage({ id, bytes }, [bytes.buffer]);
    } catch {
      if (active) port1.postMessage({ id });
    }
  };
  worker.postMessage([format, { size: source.size, port: port2 }], [port2]);
  return () => { active = false; port1.close(); };
}

export function receiveDocumentSource({ size, port }: WorkerSource): PreviewSource {
  const pending = new Map<number, (bytes?: Uint8Array) => void>();
  let nextId = 0;
  port.onmessage = ({ data }) => {
    pending.get(data.id)?.(data.bytes);
    pending.delete(data.id);
  };
  return {
    size,
    read(offset, length) {
      return new Promise<Uint8Array>((resolve, reject) => {
        const id = nextId++;
        pending.set(id, bytes => bytes ? resolve(bytes) : reject(new Error("Document read failed")));
        port.postMessage({ id, offset, length });
      });
    },
  };
}
