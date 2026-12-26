import { child, descendants, limit, officeArchive, type Archive, type Element } from "./archive.ts";
import { delimited, textOf, workbook, type Sheet } from "./tables.ts";
import type { PreviewSource } from "./range-source";
import type { DocumentFormat } from "@pi-desktop/shared";

type Run = { text: string; bold: boolean; italic: boolean; underline: boolean };
export type Block =
  | { kind: "paragraph"; runs: Run[]; heading: number; centered: boolean; list: boolean }
  | { kind: "table"; rows: string[][] }
  | { kind: "image"; index: number };
export type Preview =
  | { kind: "word"; blocks: Block[]; images: Blob[] }
  | { kind: "slides"; slides: Block[][]; images: Blob[] }
  | { kind: "tables"; sheets: Sheet[] };
export type PreviewError = "limit" | "encrypted" | "invalid";
export type ParsedDocument = Preview | { kind: "error"; reason: PreviewError };

function enabled(props: Element | undefined, key: string) {
  const flag = child(props, key);
  const value = flag ? flag.attrs.val ?? "1" : props?.attrs[key];
  return !!value && !["false", "0", "none", "off"].includes(value);
}

function paragraph(node: Element): Block {
  const props = child(node, "pPr");
  const style = child(props, "pStyle")?.attrs.val ?? "";
  const heading = /^(title|heading\s*([1-6]))$/i.exec(style);
  const runs: Run[] = [];
  for (const run of descendants(node, "r", "br", "fld")) {
    const format = child(run, "rPr");
    const text = run.name === "br" ? "\n" : Array.from(descendants(run, "t", "tab", "br", "cr"),
      (el) => el.name === "t" ? el.text : el.name === "tab" ? "\t" : "\n").join("");
    if (text) runs.push({ text, bold: enabled(format, "b"), italic: enabled(format, "i"), underline: enabled(format, "u") });
  }
  return { kind: "paragraph", runs, heading: heading ? Number(heading[2] ?? 1) : 0,
    centered: child(props, "jc")?.attrs.val === "center" || props?.attrs.algn === "ctr",
    list: !!child(props, "numPr") || !!child(props, "buChar") };
}

async function blocks(root: Element, archive: Archive, part: string) {
  const links = await archive.relationships(part);
  const result: Block[] = [];
  let items = 0;
  for (const el of descendants(root, "p", "tbl", "blip")) {
    if (el.name === "tbl") {
      const rows: string[][] = [];
      for (const tr of descendants(el, "tr")) {
        // Even a row with no cells becomes a DOM node.
        limit(++items > 20000);
        const row: string[] = [];
        for (const cell of descendants(tr, "tc")) {
          limit(++items > 20000);
          row.push(textOf(cell));
        }
        rows.push(row);
      }
      result.push({ kind: "table", rows });
    } else if (el.name === "p") {
      const block = paragraph(el);
      if (block.kind === "paragraph") items += block.runs.length;
      result.push(block);
    }
    for (const blip of el.name === "blip" ? [el] : descendants(el, "blip")) {
      const index = await archive.image(links.get(blip.attrs.embed));
      if (index !== undefined) result.push({ kind: "image", index });
    }
    limit(result.length > 5000 || items > 20000);
  }
  return result;
}

export async function parseDocument(format: Exclude<DocumentFormat, "md" | "pdf">, bytes: Uint8Array | PreviewSource): Promise<Preview> {
  if (format === "csv" || format === "tsv") {
    if (!(bytes instanceof Uint8Array)) throw new Error("Invalid table input");
    return { kind: "tables", sheets: delimited(bytes, format === "csv" ? "," : "\t") };
  }
  const archive = await officeArchive(bytes);
  try {
    if (format === "xlsx") return { kind: "tables", sheets: await workbook(archive) };
    if (format === "docx") {
      const part = "word/document.xml";
      const body = child(await archive.xml(part), "body");
      if (!body) throw new Error("Missing body");
      return { kind: "word", blocks: await blocks(body, archive, part), images: archive.images };
    }
    const path = "ppt/presentation.xml";
    const list = child(await archive.xml(path), "sldIdLst");
    if (!list?.children.length) throw new Error("Missing slides");
    limit(list.children.length > 200);
    const links = await archive.relationships(path);
    const slides: Block[][] = [];
    for (const slide of list.children) {
      const part = links.get(slide.attrs.relId);
      if (!part?.startsWith("ppt/slides/")) throw new Error("Missing slide");
      const root = child(await archive.xml(part), "cSld");
      if (!root) throw new Error("Invalid slide");
      slides.push(await blocks(root, archive, part));
    }
    return { kind: "slides", slides, images: archive.images };
  } finally {
    await archive.close();
  }
}
