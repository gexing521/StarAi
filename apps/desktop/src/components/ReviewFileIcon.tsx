/** Small file-type glyphs shared by review headings and turn summaries. */
export function ReviewFileIcon({ path }: { path: string }) {
  const extension = path.split(/[\\/]/).pop()?.split(".").pop()?.toLowerCase() ?? "";
  const kind = /^(md|mdx|markdown)$/.test(extension) ? "markdown"
    : /^(json|jsonc|json5)$/.test(extension) ? "json"
    : /^(py|pyw)$/.test(extension) ? "python"
    : /^(ts|tsx|js|jsx|mjs|cjs|html|css|scss|less|vue|svelte|rs|go|java|c|h|cpp|sh|ps1|toml|yaml|yml)$/.test(extension) ? "code" : "document";
  return <span className={`review-file-type is-${kind}`} aria-hidden="true">
    <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      {kind === "markdown" ? <path d="M2.5 13.5v-7l3 3.25 3-3.25v7M11.75 8.5v5.25m-2.25-2 2.25 2.25 2.25-2.25" strokeWidth="1.65" />
        : kind === "json" ? <path d="M7.25 3.25H6C4.5 3.25 4.5 4.6 4.5 6.1v1.1c0 1.75-1.75 1.8-1.75 2.8s1.75 1.05 1.75 2.8v1.1c0 1.5 0 2.85 1.5 2.85h1.25m5.5-13.5H14c1.5 0 1.5 1.35 1.5 2.85v1.1c0 1.75 1.75 1.8 1.75 2.8s-1.75 1.05-1.75 2.8v1.1c0 1.5 0 2.85-1.5 2.85h-1.25" />
        : kind === "python" ? <><path d="M10 2.25c-3.85 0-3.85 1-3.85 3.85h4.85v1H4.25c-2.85 0-2.85 6.8 0 6.8h1.9v-2.9c0-1.9 1-2.9 2.9-2.9h3.85c1.9 0 2.9-1 2.9-2.9v-1c0-1.9-1.9-1.95-5.8-1.95Z" fill="currentColor" stroke="none" /><path d="M10 17.75c3.85 0 3.85-1 3.85-3.85H9v-1h6.75c2.85 0 2.85-6.8 0-6.8h-1.15v2.9c0 1.9-1 2.9-2.9 2.9H7.85c-1.9 0-2.9 1-2.9 2.9v1c0 1.9 1.9 1.95 5.05 1.95Z" fill="currentColor" opacity=".62" stroke="none" /></>
        : kind === "code" ? <path d="m6.25 6.25-3.75 3.75 3.75 3.75m7.5-7.5 3.75 3.75-3.75 3.75m-2.75-8.5-2 9.5" />
        : <><path d="M6.5 2.75h5.25L15.75 6.75v9a1.5 1.5 0 0 1-1.5 1.5H6.5A1.5 1.5 0 0 1 5 15.75v-11.5a1.5 1.5 0 0 1 1.5-1.5Z" fill="currentColor" fillOpacity="0.1" /><path d="M11.5 2.75V6a1 1 0 0 0 1 1h3.25M7.75 10.5h4.5M7.75 13.25h3.25" /></>}
    </svg>
  </span>;
}
