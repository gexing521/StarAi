import { child, descendants, limit, type Archive, type Element } from "./archive.ts";

export type Sheet = { name: string; rows: string[][] };

// Include sparse gaps and repeated shared strings in the expanded display budget.
function tableBudget() {
  let cells = 0;
  let characters = 0;
  return (row: string[], value: string, index = row.length) => {
    cells += index - row.length + 1;
    characters += value.length;
    limit(index >= 256 || index < row.length || cells > 50000 || characters > 2_000_000 || value.length > 65536);
    while (row.length < index) row.push("");
    row.push(value);
  };
}

export function delimited(bytes: Uint8Array, separator: string): Sheet[] {
  limit(bytes.length > 8 * 1024 * 1024);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (text.includes("\0")) throw new Error("Not text");
  const rows: string[][] = [];
  const append = tableBudget();
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    limit(field.length > 65536);
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += c; i++; }
      else quoted = false;
    } else if (c === '"' && !field) quoted = true;
    else if (c === separator || c === "\r" || c === "\n") {
      append(row, field);
      field = "";
      if (c !== separator) {
        if (c === "\r" && text[i + 1] === "\n") i++;
        rows.push(row);
        row = [];
      }
    } else field += c;
  }
  if (quoted) throw new Error("Unclosed quote");
  if (field || row.length || text.endsWith('"')) {
    append(row, field);
    rows.push(row);
  }
  return [{ name: "", rows }];
}

export function textOf(node: Element) {
  return Array.from(descendants(node, "t"), (el) => el.text).join("");
}

function cellValue(cell: Element, shared: string[]) {
  const value = child(cell, "v")?.text;
  if (cell.attrs.t === "inlineStr") return textOf(cell);
  if (value === undefined) {
    const formula = child(cell, "f")?.text;
    return formula ? `=${formula}` : "";
  }
  if (cell.attrs.t === "s") return shared[Number(value)] ?? "";
  if (cell.attrs.t === "b") return value === "1" ? "TRUE" : "FALSE";
  return value;
}

function column(ref: string) {
  const match = /^([A-Z]{1,3})[0-9]+$/.exec(ref);
  if (!match) throw new Error("Invalid cell");
  return Array.from(match[1]).reduce((index, c) => index * 26 + c.charCodeAt(0) - 64, 0) - 1;
}

export async function workbook(archive: Archive): Promise<Sheet[]> {
  const path = "xl/workbook.xml";
  const book = await archive.xml(path);
  const links = await archive.relationships(path);
  const shared = archive.has("xl/sharedStrings.xml")
    ? Array.from(descendants(await archive.xml("xl/sharedStrings.xml"), "si"), textOf) : [];
  const sheets: Sheet[] = [];
  const append = tableBudget();
  let totalRows = 0;
  for (const sheet of descendants(book, "sheet")) {
    if (sheet.attrs.state === "hidden" || sheet.attrs.state === "veryHidden") continue;
    limit(sheets.length >= 50);
    const name = links.get(sheet.attrs.relId);
    if (!name?.startsWith("xl/worksheets/")) continue;
    const data = child(await archive.xml(name), "sheetData");
    if (!data) throw new Error("Missing worksheet");
    const rows: string[][] = [];
    for (const node of data.children) {
      if (node.name !== "row") continue;
      const index = Number(node.attrs.r ?? rows.length + 1) - 1;
      totalRows += index + 1 - rows.length;
      limit(!Number.isSafeInteger(index) || index < rows.length || totalRows > 50000);
      while (rows.length < index) rows.push([]);
      const row: string[] = [];
      for (const cell of node.children) {
        if (cell.name === "c") append(row, cellValue(cell, shared), cell.attrs.r ? column(cell.attrs.r) : row.length);
      }
      rows.push(row);
    }
    sheets.push({ name: sheet.attrs.name, rows });
  }
  if (!sheets.length) throw new Error("Missing sheets");
  return sheets;
}
