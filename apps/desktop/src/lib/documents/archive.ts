import type { PreviewSource } from "./range-source";
import { Reader, ZipReader, Uint8ArrayReader, type FileEntry } from "@zip.js/zip.js/index-native.js";
import { SaxesParser } from "saxes";

const MIB = 1024 * 1024;
export function limit(exceeded: boolean) {
  if (exceeded) throw new Error("limit");
}

export type Element = {
  name: string;
  attrs: Record<string, string>;
  text: string;
  children: Element[];
};

export function child(el: Element | undefined, name: string) {
  return el?.children.find((node) => node.name === name);
}

export function* descendants(el: Element, ...names: string[]): Generator<Element> {
  for (const node of el.children) {
    if (names.includes(node.name)) yield node;
    else yield* descendants(node, ...names);
  }
}

function xmlTree(bytes: Uint8Array, budget: { nodes: number }): Element {
  const parser = new SaxesParser({ xmlns: true });
  const stack: Element[] = [{ name: "", attrs: {}, text: "", children: [] }];
  parser.on("doctype", () => { throw new Error("Invalid XML"); });
  parser.on("opentag", (tag) => {
    limit(++budget.nodes > 180000 || stack.length > 80);
    const attrs: Record<string, string> = Object.create(null);
    for (const attr of Object.values(tag.attributes)) {
      if (attr.prefix === "xmlns") continue;
      attrs[attr.local === "id" && attr.prefix ? "relId" : attr.local] = attr.value;
    }
    const node: Element = { name: tag.local, attrs, children: [], text: "" };
    stack.at(-1)!.children.push(node);
    stack.push(node);
  });
  const text = (value: string) => { stack.at(-1)!.text += value; };
  parser.on("text", text);
  parser.on("cdata", text);
  parser.on("closetag", () => { stack.pop(); });
  parser.write(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).close();
  return stack[0].children[0];
}

// Only in-archive names are resolved. Never turn document input into a URL or a disk path.
function internalTarget(part: string, target: string): string | undefined {
  if (!target || /[:\\?#\0]/.test(target) || target.startsWith("//")) return;
  const pieces = target.startsWith("/") ? [] : part.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "..") {
      if (!pieces.pop()) return;
    } else if (segment && segment !== ".") pieces.push(segment);
  }
  return pieces.join("/");
}

// Limit decoded pixel cost as well as compressed bytes. SVG, animation and
// external images never reach the renderer.
function raster(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length > 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && view.getUint32(12) === 0x49484452) {
    for (let i = 8; i + 8 < bytes.length; i += view.getUint32(i) + 12) {
      if (view.getUint32(i + 4) === 0x6163544c) return;
    }
    return { type: "image/png", pixels: view.getUint32(16) * view.getUint32(20) };
  }
  if (bytes.length > 10 && view.getUint16(0) === 0xffd8) {
    for (let i = 2; i + 9 < bytes.length && bytes[i] === 255;) {
      const marker = bytes[i + 1];
      if (marker >= 0xc0 && marker <= 0xc3) {
        return { type: "image/jpeg", pixels: view.getUint16(i + 5) * view.getUint16(i + 7) };
      }
      if (marker === 0xda) break;
      i += view.getUint16(i + 2) + 2;
    }
  }
}

class FilePartReader extends Reader<PreviewSource> {
  private readonly source: PreviewSource;
  constructor(source: PreviewSource) {
    super(source);
    this.source = source;
    this.size = source.size;
  }
  readUint8Array(offset: number, length: number) {
    return this.source.read(offset, length);
  }
}

export async function officeArchive(bytes: Uint8Array | PreviewSource) {
  const source = bytes instanceof Uint8Array ? new Uint8ArrayReader(bytes) : new FilePartReader(bytes);
  const start = await source.readUint8Array(0, 2);
  if (start[0] === 0xd0 && start[1] === 0xcf) throw new Error("encrypted");
  const reader = new ZipReader(source, {
    useWebWorkers: false, useCompressionStream: true, checkSignature: true, checkOverlappingEntry: true,
  });
  const entries = new Map<string, FileEntry>();
  let count = 0;
  let total = 0;
  for await (const entry of reader.getEntriesGenerator()) {
    limit(++count > 2048 || entry.filename.length > 512);
    if (entry.directory) continue;
    if (entry.encrypted) throw new Error("encrypted");
    if (entries.has(entry.filename)) throw new Error("Duplicate part");
    total += entry.uncompressedSize;
    limit(!Number.isSafeInteger(total) || total > 64 * MIB);
    entries.set(entry.filename, entry);
  }
  const budget = { nodes: 0 };
  const used = new Set<string>();
  async function read(name: string) {
    const entry = entries.get(name);
    if (!entry || used.has(name)) throw new Error("Missing or repeated part");
    used.add(name);
    limit(entry.uncompressedSize > 8 * MIB);
    const data = new Uint8Array(entry.uncompressedSize);
    let offset = 0;
    // Do not trust ZIP header sizes. Stop at the first excess output chunk.
    await entry.getData(new WritableStream<Uint8Array>({ write(chunk) {
      limit(offset + chunk.length > data.length);
      data.set(chunk, offset);
      offset += chunk.length;
    } }));
    if (offset !== data.length) throw new Error("Incomplete ZIP entry");
    return data;
  }
  const xml = async (name: string) => xmlTree(await read(name), budget);
  async function relationships(part: string) {
    const path = part.replace(/([^/]+)$/, "_rels/$1.rels");
    const links = new Map<string, string>();
    if (entries.has(path)) {
      for (const { attrs } of (await xml(path)).children) {
        if (attrs.TargetMode && attrs.TargetMode !== "Internal") continue;
        const name = internalTarget(part, attrs.Target);
        if (name && entries.has(name)) links.set(attrs.Id, name);
      }
    }
    return links;
  }
  const images: Blob[] = [];
  const ids = new Map<string, { id: number; pixels: number } | undefined>();
  let pixels = 0;
  let references = 0;
  async function image(name?: string) {
    if (!name || !/^(?:word|ppt)\/media\/[^/]+\.(?:png|jpe?g)$/i.test(name)) return;
    if (!ids.has(name)) {
      const data = await read(name);
      const info = raster(data);
      ids.set(name, info?.pixels ? {
        id: images.push(new Blob([data], { type: info.type })) - 1,
        pixels: info.pixels,
      } : undefined);
    }
    const item = ids.get(name);
    if (!item) return;
    // Each placement can create its own decoded image, even for the same part.
    pixels += item.pixels;
    limit(pixels > 32000000 || ++references > 100);
    return item.id;
  }
  return { xml, relationships, image, images, has: (name: string) => entries.has(name), close: () => reader.close() };
}

export type Archive = Awaited<ReturnType<typeof officeArchive>>;
