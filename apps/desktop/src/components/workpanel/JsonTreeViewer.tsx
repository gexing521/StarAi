import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconChevronRight, IconCopy } from "../icons";
import { Button, cx } from "../ui";
import { parseStructuredJson } from "./file-viewer-helpers";

const INITIAL_CHILD_CAP = 100;

function matchesJsonSearch(key: string | undefined, value: unknown, needle: string): boolean {
  if (!needle) return true;
  if (key && key.toLowerCase().includes(needle)) return true;
  if (value === null || typeof value !== "object") {
    return String(value).toLowerCase().includes(needle);
  }
  if (Array.isArray(value)) {
    return value.some((item, index) => matchesJsonSearch(String(index), item, needle));
  }
  return Object.entries(value as Record<string, unknown>).some(([k, v]) =>
    matchesJsonSearch(k, v, needle),
  );
}

function JsonNode({
  label,
  value,
  depth,
  expandOverride,
  needle,
  onCopyValue,
}: {
  label?: string;
  value: unknown;
  depth: number;
  expandOverride: "auto" | "all" | "none";
  needle: string;
  onCopyValue: (text: string) => void;
}) {
  const { t } = useTranslation();
  const isObject = value !== null && typeof value === "object";
  const isArray = Array.isArray(value);
  const [localOpen, setLocalOpen] = useState<boolean | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_CHILD_CAP);

  const defaultOpen =
    expandOverride === "all"
      ? true
      : expandOverride === "none"
        ? depth === 0
        : needle
          ? true
          : depth < 2;
  const open = localOpen ?? defaultOpen;

  if (needle && !matchesJsonSearch(label, value, needle)) {
    return null;
  }

  if (!isObject) {
    const kind =
      value === null
        ? "null"
        : typeof value === "string"
          ? "string"
          : typeof value === "number"
            ? "number"
            : typeof value === "boolean"
              ? "boolean"
              : "other";
    const formatted = kind === "string" ? JSON.stringify(value) : String(value);
    const display = formatted.length > 260 ? `${formatted.slice(0, 260)}…` : formatted;
    const hit = Boolean(needle && (label?.toLowerCase().includes(needle) || formatted.toLowerCase().includes(needle)));
    return (
      <div className={cx("json-tree-row", hit && "is-match")} style={{ paddingLeft: depth * 16 + 18 }}>
        {label !== undefined && (
          <>
            <span className="json-tree-key">{label}</span>
            <span className="json-tree-colon">: </span>
          </>
        )}
        <span className={cx("json-tree-val", `is-${kind}`)} title={formatted}>
          {display}
        </span>
        <button
          type="button"
          className="json-tree-copy"
          aria-label={t("chat.copy")}
          title={t("chat.copy")}
          onClick={() => onCopyValue(typeof value === "string" ? value : formatted)}
        >
          <IconCopy size={11} />
        </button>
      </div>
    );
  }

  const entries: Array<[string, unknown]> = isArray
    ? (value as unknown[]).map((item, idx) => [String(idx), item])
    : Object.entries(value as Record<string, unknown>);
  const count = entries.length;
  const summary = isArray ? `[${count}]` : `{${count}}`;
  const slice = entries.slice(0, visibleLimit);
  const remaining = count - slice.length;

  return (
    <div className="json-tree-branch">
      <div
        className={cx("json-tree-row is-container", Boolean(needle && label?.toLowerCase().includes(needle)) && "is-match")}
        style={{ paddingLeft: depth * 16 + 4 }}
      >
        <button
          type="button"
          className="json-tree-toggle"
          aria-expanded={open}
          onClick={() => setLocalOpen(!open)}
        >
          <span className={cx("json-tree-caret", open && "open")} aria-hidden>
            <IconChevronRight size={12} />
          </span>
          {label !== undefined && (
            <>
              <span className="json-tree-key">{label}</span>
              <span className="json-tree-colon">: </span>
            </>
          )}
          <span className="json-tree-summary">{summary}</span>
        </button>
        <button
          type="button"
          className="json-tree-copy"
          aria-label={t("chat.copy")}
          title={t("chat.copy")}
          onClick={() => onCopyValue(JSON.stringify(value, null, 2))}
        >
          <IconCopy size={11} />
        </button>
      </div>
      {open && (
        <div className="json-tree-children">
          {slice.map(([childKey, childVal]) => (
            <JsonNode
              key={childKey}
              label={childKey}
              value={childVal}
              depth={depth + 1}
              expandOverride={expandOverride}
              needle={needle}
              onCopyValue={onCopyValue}
            />
          ))}
          {remaining > 0 && (
            <div className="json-tree-more" style={{ paddingLeft: (depth + 1) * 16 + 18 }}>
              <button
                type="button"
                className="json-tree-more-btn"
                onClick={() => setVisibleLimit((prev) => prev + INITIAL_CHILD_CAP)}
              >
                {t("panel.files.showMoreItems", { count: remaining })}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function JsonTreeViewer({
  content,
  path,
  searchQuery = "",
  onSwitchToSource,
  onCopyValue,
}: {
  content: string;
  path: string;
  searchQuery?: string;
  onSwitchToSource: () => void;
  onCopyValue: (text: string) => void;
}) {
  const { t } = useTranslation();
  const [expandState, setExpandState] = useState<{ mode: "auto" | "all" | "none"; rev: number }>({
    mode: "auto",
    rev: 0,
  });
  const parsed = useMemo(() => parseStructuredJson(content, path), [content, path]);
  const needle = searchQuery.trim().toLowerCase();

  if (!parsed.ok) {
    return (
      <div className="json-tree-error">
        <p className="json-tree-error-title">{t("panel.files.jsonParseError")}</p>
        <p className="json-tree-error-detail">{parsed.error}</p>
        <Button type="button" onClick={onSwitchToSource}>
          {t("panel.files.source")}
        </Button>
      </div>
    );
  }

  return (
    <div className="json-tree-wrap">
      <div className="document-toolbar">
        <span>
          {parsed.isJsonl
            ? t("panel.files.jsonlRecords", {
                count: Array.isArray(parsed.value) ? parsed.value.length : 0,
              })
            : Array.isArray(parsed.value)
              ? t("panel.files.jsonArrayCount", { count: parsed.value.length })
              : parsed.value && typeof parsed.value === "object"
                ? t("panel.files.jsonObjectCount", {
                    count: Object.keys(parsed.value as Record<string, unknown>).length,
                  })
                : "JSON"}
        </span>
        <div className="json-tree-actions">
          <button
            type="button"
            className="file-viewer-inline-btn"
            onClick={() => setExpandState((prev) => ({ mode: "all", rev: prev.rev + 1 }))}
          >
            {t("panel.files.expandAll")}
          </button>
          <button
            type="button"
            className="file-viewer-inline-btn"
            onClick={() => setExpandState((prev) => ({ mode: "none", rev: prev.rev + 1 }))}
          >
            {t("panel.files.collapseAll")}
          </button>
        </div>
      </div>
      <div className="json-tree" key={expandState.rev}>
        <JsonNode
          value={parsed.value}
          depth={0}
          expandOverride={expandState.mode}
          needle={needle}
          onCopyValue={onCopyValue}
        />
      </div>
    </div>
  );
}
