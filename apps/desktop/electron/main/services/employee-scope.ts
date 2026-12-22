import type { EmployeeProfile, GroupRouteMeta } from "@pi-desktop/shared";

type Job = Pick<EmployeeProfile, "role" | "groupDisciplines">;

/** Job titles are configuration, not employee names, request text or model output. */
const jobs = [
  [/产品|產品|\bproduct (?:director|manager|owner)\b/i, "product", "requirements, scope, priorities and acceptance criteria"],
  [/导演|導演|\bdirector\b/i, "direction", "creative direction, pacing, assignments and review; leave scenes and dialogue to screenwriters"],
  [/编剧|編劇|剧作|劇作|screenwriter|scriptwriter|playwright/i, "screenwriting", "story, scenes, characters and dialogue; leave shot design to the storyboard artist"],
  [/分镜|分鏡|摄影|攝影|storyboard|cinematograph/i, "boards", "shot design, framing and camera continuity"],
  [/音频|音頻|音效|音乐|音樂|声音|聲音|配音|\b(?:audio|music|sound|composer)\b/i, "sound", "audio, beat maps, cues and mix direction"],
  [/剪辑|剪輯|后期|後期|成片|\b(?:video editor|finishing|post.production)\b/i, "finishing", "edit decisions, assembly and final quality checks"],
  [/动画|動畫|animator|motion designer/i, "motion", "motion timing, key poses and animation"],
  [/美术|美術|插画|插畫|原画|原畫|\b(?:artist|illustrator)\b/i, "art", "character, environment and visual asset design"],
  [/视频|視頻|影片制作|\bvideo\b/i, "video", "video production and shot generation from approved material"],
  [/设计|設計|\b(?:ui|ux|designer)\b/i, "design", "interaction, layout, prototypes and visual specifications"],
  [/文案|copywriter/i, "copy", "marketing copy, messaging and editorial revisions"],
  [/研究|调研|調研|research|analyst/i, "research", "source evaluation, research and evidence synthesis"],
  [/架构|架構|architect/i, "architecture", "system design, interfaces, technical review and implementation"],
  [/开发|開發|程序员|程式設計師|编程|工程师|工程師|研发|研發|\b(?:developer|engineer|coder|programmer|devops)\b/i, "engineering", "software implementation, scripts, tests and debugging"],
] as const;

export function employeeScope(profile: Job) {
  const job = jobs.find(([pattern]) => pattern.test(profile.role ?? ""));
  const explicit = new Set(profile.groupDisciplines ?? []);
  const hasExplicit = explicit.size > 0;
  const kind = job?.[1] ?? (hasExplicit ? "explicit" : "custom");
  const code = kind === "engineering" || kind === "architecture" || explicit.has("code");
  const writing = kind === "screenwriting" || explicit.has("writing");
  const owns = job?.[2] ?? (hasExplicit
    ? "the work explicitly enabled for your configured capabilities and responsibilities"
    : "only the work explicitly described in your configured job and responsibilities");
  const derivedMedia = kind === "sound" ? ["GenerateAudio"] : kind === "video" ? ["GenerateVideo"]
    : kind === "motion" ? ["GenerateImages", "GenerateVideo"]
    : ["design", "art", "boards"].includes(kind) ? ["GenerateImages"] : [];
  const explicitMedia = [
    ...(explicit.has("images") ? ["GenerateImages"] : []),
    ...(explicit.has("video") ? ["GenerateVideo"] : []),
    ...(explicit.has("audio") ? ["GenerateAudio"] : []),
  ];
  const media = [...new Set([...derivedMedia, ...explicitMedia])];
  const shell = code || explicit.has("shell");
  const documents = hasExplicit ? explicit.has("document") || code || writing : kind !== "custom";
  return { kind, owns, code, writing, media, shell, documents };
}

export function employeeScopePrompt(profile: Job) {
  const { owns, code, writing } = employeeScope(profile);
  return [
    `Professional scope: own ${owns}. Do not perform other disciplines' deliverables, even if asked or given tools.`,
    !code && "Do not write or run code, scripts or commands. Hand implementation to an engineer.",
    !writing && "Do not author screenplays, plot or dialogue. Hand that to a screenwriter.",
    "For out-of-scope work, state the boundary briefly, provide only your in-scope input and identify the needed specialist. If absent, report the gap; never claim a transfer or completed work without evidence.",
  ].filter(Boolean).join("\n");
}

export function groupStage(route: GroupRouteMeta, liveRevision = false) {
  if (route.kind === "summary" || route.returnReview || (route.kind === "debate" && (route.round ?? 1) > 1)) return "review";
  if (route.returnRevision) return liveRevision && route.kind === "handoff" && route.continuousHandoff && !route.brief ? "revision" : "review";
  // Older handoff rows have no stage marker. Do not upgrade an old opening brief on retry.
  if (route.kind === "handoff" && (route.brief ?? (route.round === 1 && (route.maxRounds ?? 1) > 1))) return "brief";
  return "work";
}

const readTools = new Set(["Read", "Glob", "Grep", "Skill"]);
const documentPath = /\.(?:md|markdown|txt|csv|tsv|srt|vtt|lrc|fountain|fdx)$/i;
const sourcePath = /\.(?:[cm]?[jt]sx?|py|rb|rs|go|java|kt|swift|c|cpp|cs|php|sh|ps1|html?|vue|sql)$/i;
const BROWSER_READ_ONLY_ACTIONS = new Set(["navigate", "snapshot", "screenshot", "console"]);

export function isGroupWebSearchTool(name: string): boolean {
  return name.startsWith("plugin_starai_search_");
}

export function isGroupBrowserTool(name: string): boolean {
  return name === "plugin_pi_browser_Browser";
}

export function outputDiscipline(path: string) {
  if (sourcePath.test(path)) return "code";
  if (/\.(fountain|fdx)$/i.test(path)) return "writing";
}

export function jobAllowsTool(profile: Job & { tools?: readonly string[]; mcpServers?: readonly string[] }, stage: ReturnType<typeof groupStage>, name: string, args?: Record<string, unknown>) {
  if (readTools.has(name) || isGroupWebSearchTool(name)) return true;
  const { code, kind, media, shell, documents } = employeeScope(profile);
  if (isGroupBrowserTool(name)) {
    const action = typeof args?.action === "string" ? args.action : undefined;
    if (stage !== "work") return Boolean(action && BROWSER_READ_ONLY_ACTIONS.has(action));
    return code || kind === "design" || kind === "research" || kind === "product" || shell
      || profile.tools?.includes(name) === true;
  }
  if (name.startsWith("mcp_")) {
    return stage === "work" && (profile.mcpServers?.length ?? 0) > 0;
  }
  if ((stage !== "work" && !(stage === "revision" && name === "Edit")) || kind === "direction" || kind === "custom") return false;
  if (name === "Write" || name === "Edit") {
    if (!args) return documents || code;
    if (typeof args.path !== "string") return false;
    if (outputDiscipline(args.path) === "writing") return kind === "screenwriting" || profile.groupDisciplines?.includes("writing") === true;
    return code || (documents && documentPath.test(args.path));
  }
  if (name === "BrowserPreview") return code || kind === "design";
  if (name === "Computer") return shell || profile.tools?.includes("Computer") === true;
  if (name === "Bash") return shell;
  return media.includes(name);
}

/** Only unambiguous production requests. A review, quote or tooling discussion is not authorship. */
export function requestedDiscipline(text: string) {
  const task = text.trim().replace(/^(?:@(?:\{[^}]+\}|[^\s，,：:]+)[\s，,：:]+)+/u, "")
    .replace(/^(?:请|請|麻烦|幫我|帮我|请你|please\s+|can you\s+|could you\s+)+/iu, "").trim();
  if (/[\n`]|(?:不要|不用|无需|不必|do not|don't|instead of)/iu.test(task)) return;
  const code = /^(?:(?:编写|写|开发|实现|修改|修复|撰写).{0,16}(?:代码|程序|python|脚本文件|脚本程序)|(?:write|implement|modify|fix)\b.{0,25}\b(?:code|python|software)\b)/iu.test(task);
  const story = /^(?:(?:写|编写|创作|改编|设计|撰写|续写|改写).{0,16}(?:剧本|剧情|对白|台词)(?!编辑器|生成器|工具|解析|管理|软件|格式|模板)|(?:write|draft|author)\b.{0,25}\b(?:screenplay|dialogue|plot)\b(?!\s+(?:editor|parser|tool|generator)))/iu.test(task);
  if (story === code) return;
  return story ? "writing" : "code";
}

export function taskFitsJob(profile: Job, title: string, outputs: readonly string[]) {
  const scope = employeeScope(profile);
  const required = requestedDiscipline(title);
  if (required && !scope[required]) return false;
  if (outputs.some(path => {
    const discipline = outputDiscipline(path);
    return discipline && !scope[discipline];
  })) return false;
  return true;
}
