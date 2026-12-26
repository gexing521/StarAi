import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import test from "node:test";
import { unified } from "unified";
import {
  markdownLinkFileTarget,
  remarkChatFileLinks,
} from "../src/lib/chat-links.ts";
import {
  absoluteImagePath,
  remarkLocalImagePaths,
} from "../src/lib/markdown-image-paths.ts";
import {
  remarkNormalizeWrappedMarkdownLinkDestinations,
  remarkPreserveWindowsLinkBackslashes,
} from "../src/lib/markdown-link-destinations.ts";

const markdownSource = await readFile(
  new URL("../src/components/Markdown.tsx", import.meta.url),
  "utf8",
);

function collectLinks(node, links = []) {
  if (Array.isArray(node)) {
    for (const child of node) collectLinks(child, links);
  } else if (node && typeof node === "object") {
    if (node.type === "link") links.push(node.url);
    collectLinks(node.children, links);
  }
  return links;
}

function collectNodes(node, types, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, types, out);
  } else if (node && typeof node === "object") {
    if (types.has(node.type)) out.push(node);
    collectNodes(node.children, types, out);
  }
  return out;
}

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkNormalizeWrappedMarkdownLinkDestinations);

test("wrapped linked-host HTTP destinations become clickable HTTP links", () => {
  const source = [
    "[#1106](([github.com](https://github.com/vastsa/PI-Desktop/issues/1106)))",
    "[#1107](([github.com](https://github.com/vastsa/PI-Desktop/issues/1107)))",
  ].join("\n");
  const tree = processor.runSync(processor.parse(source));

  assert.deepEqual(collectLinks(tree), [
    "https://github.com/vastsa/PI-Desktop/issues/1106",
    "https://github.com/vastsa/PI-Desktop/issues/1107",
  ]);
});

test("ordinary links and non-HTTP destinations are not rewritten", () => {
  const tree = {
    type: "root",
    children: [
      { type: "link", url: "https://example.com/issue", children: [] },
      { type: "link", url: "([site](javascript:alert(1)))", children: [] },
      { type: "link", url: "([site](file:///tmp/issue))", children: [] },
    ],
  };
  processor.runSync(tree);

  assert.deepEqual(collectLinks(tree), [
    "https://example.com/issue",
    "([site](javascript:alert(1)))",
    "([site](file:///tmp/issue))",
  ]);
});

test("Windows paths in Markdown links keep backslashes before dot/underscore/punctuation segments", () => {
  const scratchPath = String.raw`C:\Users\Lenovo\.pi-desktop\scratch\7d277407-9d1f-4a43-a808-f049a3c903b8\引理逐条核对说明.docx`;
  const spacedPath = String.raw`C:\Users\Lenovo\.pi-desktop\scratch\my docs\_drafts\-final.docx`;
  const titledPath = String.raw`C:\Users\Lenovo\.pi-desktop\scratch\a.docx`;
  const nestedLabelPath = String.raw`C:\Users\Lenovo\.pi-desktop\.env`;
  const uncPath = String.raw`\\fileserver\team\.pi-desktop\spec.docx`;
  const relPath = String.raw`.\.pi-desktop\notes\_todo.md`;

  const source = [
    `- [下载引理逐条核对说明 (Word, 2 页)](${scratchPath})`,
    `- [带空格](<${spacedPath}>)`,
    `- [带标题](${titledPath} "说明")`,
    `- [\`a](b)\` [v2]](${nestedLabelPath})`,
    `- [UNC](${uncPath})`,
    `- [相对路径](${relPath})`,
    `- [双反斜杠](C:\\\\Users\\\\Lenovo\\\\.pi-desktop\\\\scratch\\\\a.docx)`,
    `- [部分转义](C:\\Users\\Lenovo\\\\.pi-desktop\\scratch\\a.docx)`,
  ].join("\n");

  const winProcessor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkNormalizeWrappedMarkdownLinkDestinations)
    .use(remarkPreserveWindowsLinkBackslashes, source)
    .use(remarkLocalImagePaths)
    .use(remarkChatFileLinks(null, null));

  const tree = winProcessor.runSync(winProcessor.parse(source));
  const targets = collectLinks(tree).map((href) => markdownLinkFileTarget(href, null, null)?.path);

  assert.deepEqual(targets, [
    scratchPath,
    spacedPath,
    titledPath,
    nestedLabelPath,
    uncPath,
    ".pi-desktop/notes/_todo.md",
    titledPath,
    titledPath,
  ]);
});

test("Windows image and reference-definition destinations keep backslashes before punctuation", () => {
  const imagePath = String.raw`C:\Users\Lenovo\.pi-desktop\scratch\7d277407\chart_1.png`;
  const defPath = String.raw`C:\Users\Lenovo\.pi-desktop\scratch\7d277407\引理逐条核对说明.docx`;
  const source = [
    `![图](${imagePath})`,
    "",
    "[下载][doc]",
    "",
    `[doc]: ${defPath}`,
  ].join("\n");

  const winProcessor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkPreserveWindowsLinkBackslashes, source)
    .use(remarkLocalImagePaths)
    .use(remarkChatFileLinks(null, null));

  const tree = winProcessor.runSync(winProcessor.parse(source));
  const [img] = collectNodes(tree, new Set(["image"]));
  const [def] = collectNodes(tree, new Set(["definition"]));

  assert.equal(absoluteImagePath(img.url), imagePath);
  assert.equal(markdownLinkFileTarget(def.url, null, null)?.path, defPath);
});

test("bare Windows paths in prose keep backslashes while normal Markdown escapes stay intact", () => {
  const scratchPath = String.raw`C:\Users\Lenovo\.pi-desktop\scratch\7d277407\引理逐条核对说明.docx`;
  const source = String.raw`\*重要\*：文件已保存到 ${scratchPath}，而 [普通链接](https://example.com/a\(1\)) 和 [POSIX](dir/a\(1\).md) 保持不变。`;

  const winProcessor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkPreserveWindowsLinkBackslashes, source)
    .use(remarkChatFileLinks(null, null));

  const tree = winProcessor.runSync(winProcessor.parse(source));
  const links = collectNodes(tree, new Set(["link"]));
  const texts = collectNodes(tree, new Set(["text"])).map((n) => n.value).join("");

  assert.match(texts, /^\*重要\*：/);
  assert.equal(markdownLinkFileTarget(links[0].url, null, null)?.path, scratchPath);
  assert.equal(links[1].url, "https://example.com/a(1)");
  assert.equal(links[2].url, "dir/a(1).md");
});

test("Markdown installs the normalizers before local image/link encoders and rehype sanitizer", () => {
  assert.match(
    markdownSource,
    /staticRemarkPlugins\s*=\s*\[[\s\S]*?remarkNormalizeWrappedMarkdownLinkDestinations/,
  );
  assert.match(
    markdownSource,
    /remarkPreserveWindowsLinkBackslashes\(originalRaw\),[\s\S]*?remarkLocalImagePaths,[\s\S]*?remarkChatFileLinks\(workspaceRoot, baseDir\)/,
  );
});

test("ReactMarkdown attacher invocation preserves Windows backslashes, trailing directory backslashes, and unbracketed spaced local links", () => {
  const cases = [
    [
      String.raw`[说明](C:\Users\Lenovo\.pi-desktop\scratch\7d277407\引理_说明.docx)`,
      String.raw`C:\Users\Lenovo\.pi-desktop\scratch\7d277407\引理_说明.docx`,
    ],
    [
      String.raw`[打开目录](C:\Users\tal\Desktop\经营未来\)`,
      String.raw`C:\Users\tal\Desktop\经营未来`,
    ],
    [
      String.raw`[打开目录](<C:\Users\tal\Desktop\经营未来\>)`,
      String.raw`C:\Users\tal\Desktop\经营未来`,
    ],
    [
      "[打开第1篇](/Users/tal/Desktop/经营未来/01 把推土机开上街)",
      "/Users/tal/Desktop/经营未来/01 把推土机开上街",
    ],
    [
      String.raw`[打开第1篇](C:\Users\tal\Desktop\经营未来\01 把推土机开上街)`,
      String.raw`C:\Users\tal\Desktop\经营未来\01 把推土机开上街`,
    ],
    [
      String.raw`[片段信息](C:\Users\tal\.pi-desktop\01 把推土机\片段信息.txt)`,
      String.raw`C:\Users\tal\.pi-desktop\01 把推土机\片段信息.txt`,
    ],
  ];

  for (const [source, expected] of cases) {
    const markup = renderToStaticMarkup(
      React.createElement(ReactMarkdown, {
        remarkPlugins: [
          remarkGfm,
          remarkNormalizeWrappedMarkdownLinkDestinations,
          remarkPreserveWindowsLinkBackslashes(source),
          remarkLocalImagePaths,
          remarkChatFileLinks(null, null),
        ],
        rehypePlugins: [rehypeRaw, rehypeSanitize],
        children: source,
      }),
    );
    const href = markup.match(/<a href="([^"]+)"/)?.[1];
    assert.ok(href, `expected clickable anchor for ${source}, got ${markup}`);
    assert.equal(markdownLinkFileTarget(href, null, null)?.path, expected, source);
  }
});
