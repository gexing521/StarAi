// Adapted from zenstory-ai/oh-story-dsh@30ed909 (MIT). See LICENSE.
import { levelTwoSections, bulletFields, firstField } from "./markdown";
export interface DramaScreenplayScene {
  readonly id: string;
  readonly shortId: string;
  readonly heading: string;
  readonly place: string;
  readonly space?: string | undefined;
  readonly time?: string | undefined;
  readonly dialogueCount: number;
  readonly path: string;
  readonly offset: number;
}

export interface DramaCutSubtitle {
  readonly startSeconds: number;
  readonly endSeconds: number;
  readonly text: string;
}

export interface DramaCutScreenText {
  readonly startSeconds: number;
  readonly endSeconds: number;
  readonly text: string;
}

export interface DramaCutAudioCue {
  readonly kind: "sfx" | "voice" | "bgm";
  readonly startSeconds: number;
  readonly endSeconds?: number | undefined;
  readonly label: string;
}

export interface DramaCutItem {
  readonly id: string;
  readonly index: number;
  readonly label: string;
  readonly title: string;
  readonly sourceId?: string | undefined;
  readonly sourcePath?: string | undefined;
  readonly inSeconds: number;
  readonly outSeconds: number;
  readonly startSeconds: number;
  readonly durationSeconds: number;
  readonly sound?: string | undefined;
  readonly subtitles: readonly DramaCutSubtitle[];
  readonly screenTexts: readonly DramaCutScreenText[];
  readonly audioCues: readonly DramaCutAudioCue[];
}

export interface DramaCutList {
  readonly path: string;
  readonly targetSeconds?: number | undefined;
  readonly aspectSpec?: string | undefined;
  readonly loudness?: string | undefined;
  readonly totalSeconds: number;
  readonly cuts: readonly DramaCutItem[];
}

export function parseEpisodeTitle(
  documents: Readonly<Record<string, string>> | undefined,
  episodeDirectory: string
): string {
  const episodeCode = episodeDirectory.split("/").at(-1) ?? episodeDirectory;
  const screenplay = documents?.[`${episodeDirectory}/剧本.md`];
  if (screenplay !== undefined) {
    const h1 = /^#\s+(.+)$/mu.exec(screenplay)?.[1]?.trim();
    if (h1 !== undefined && h1 !== "") {
      const stripped = h1.replace(new RegExp(`^${episodeCode.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\s*[·｜|：:-]?\\s*`, "iu"), "").trim();
      if (stripped !== "") return stripped;
      return h1;
    }
  }
  return episodeCode;
}

export function parseEpisodeAspect(
  documents: Readonly<Record<string, string>> | undefined,
  episodeDirectory: string
): "wide" | "tall" {
  const cutList = documents?.[`${episodeDirectory}/剪辑单.md`];
  if (cutList !== undefined) {
    const aspect = firstField(cutListHeaderFields(cutList), "画幅与帧率", "画幅");
    const dimensions = aspect?.match(/([0-9]{2,5})\s*[×xX*]\s*([0-9]{2,5})/u);
    if (dimensions !== undefined && dimensions !== null) {
      const width = Number(dimensions[1]);
      const height = Number(dimensions[2]);
      if (width > 0 && height > 0) return height > width ? "tall" : "wide";
    }
  }
  const sources = [
    cutList,
    documents?.[`${episodeDirectory}/视觉设定.md`],
    documents?.[`${episodeDirectory}/图片提示词.md`]
  ].filter((value): value is string => value !== undefined && value !== "").join("\n");
  if (/(?:9\s*[:：]\s*16|竖屏)/iu.test(sources)) return "tall";
  if (/(?:16\s*[:：]\s*9|横屏)/iu.test(sources)) return "wide";
  return "wide";
}

export function parseScreenplayScenes(path: string, content: string): DramaScreenplayScene[] {
  return levelTwoSections(content).flatMap((section) => {
    const heading = section.heading.trim();
    const idMatch = /^([A-Z][A-Z0-9-]{2,})(?:\s*[·｜|]?\s*(.*))?$/u.exec(heading);
    if (idMatch?.[1] === undefined) return [];
    const id = idMatch[1];
    const shortId = id.replace(/^EP\d+-/iu, "");
    const rest = (idMatch[2] ?? "").trim();
    const parts = rest === "" ? [] : rest.split(/\s*[·｜|]\s*/u).map((part) => part.trim()).filter(Boolean);
    let space: string | undefined;
    let time: string | undefined;
    const placeParts: string[] = [];
    for (const part of parts) {
      if (space === undefined && /^(?:内|外|内\/外|外\/内|室内|室外)$/u.test(part)) {
        space = part;
      } else if (time === undefined && /^(?:日|夜|清晨|早晨|上午|中午|午后|下午|黄昏|傍晚|夜晚|深夜|凌晨|白天|晚)$/u.test(part)) {
        time = part;
      } else {
        placeParts.push(part);
      }
    }
    const place = placeParts.join(" · ") || rest || id;
    const dialogueCount = section.body.split(/\r?\n/u).filter((line) => {
      const trimmed = line.trim();
      if (trimmed === "" || /^[#>*\-[【(（]/u.test(trimmed)) return false;
      return /^[^：:\s]{1,12}(?:（[^）]{1,24}）|\([^)]{1,24}\))?[：:]\s*\S/u.test(trimmed);
    }).length;
    return [{
      id,
      shortId,
      heading: rest || id,
      place,
      space,
      time,
      dialogueCount,
      path,
      offset: section.offset
    }];
  });
}

function parseTimeRange(value: string) {
  const match = /^([0-9]*\.[0-9]+|[0-9]+)\s*[-–—－−~～]\s*([0-9]*\.[0-9]+|[0-9]+)(?:\s+(.+))?$/u.exec(value.trim());
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  const [, from, to, text] = match;
  const start = Number(from);
  const end = Number(to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  return { start, end: Math.max(start, end), text: text?.trim(), decimal: from.includes(".") && to.includes(".") };
}

function parseCutSubtitle(
  value: string,
  numbered: boolean,
  windowValue: string | undefined,
  cursor: number,
  durationSeconds: number
): DramaCutSubtitle | undefined {
  if (value === "无") return undefined;
  const inline = parseTimeRange(value);
  // The renderer treats text starting with a range such as 「3-5 天」 as dialogue.
  // Only numbered cues allow integer seconds.
  const hasInlineTiming = inline?.text !== undefined && (numbered || inline.decimal);
  if (numbered && !hasInlineTiming) return undefined;
  const timing = hasInlineTiming ? inline : windowValue === undefined ? undefined : parseTimeRange(windowValue);
  if (!hasInlineTiming && windowValue !== undefined && (timing === undefined || timing.text !== undefined)) return undefined;
  const text = (hasInlineTiming ? inline.text : value)?.replace(/[（(]重点[：:]\s*.+?\s*[）)]$/u, "").trim();
  if (!text) return undefined;
  return {
    startSeconds: cursor + (timing?.start ?? 0),
    endSeconds: cursor + (timing?.end ?? durationSeconds),
    text
  };
}

function parseNumericSeconds(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = /([0-9]*\.[0-9]+|[0-9]+)/u.exec(value);
  if (match?.[1] === undefined) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function cutListHeaderFields(content: string): ReadonlyMap<string, string> {
  const firstHeading = content.search(/^##[ \t]+CUT-[A-Z0-9-]+/imu);
  return bulletFields(firstHeading < 0 ? content : content.slice(0, firstHeading));
}

export function parseCutList(path: string, content: string): DramaCutList | undefined {
  if (content.trim() === "") return undefined;
  const headerFields = cutListHeaderFields(content);
  const targetSeconds = parseNumericSeconds(firstField(headerFields, "成片目标时长", "目标时长"));
  const aspectSpec = firstField(headerFields, "画幅与帧率", "画幅");
  const loudness = firstField(headerFields, "交付响度", "响度");

  let cursor = 0;
  const cuts: DramaCutItem[] = [];
  for (const section of levelTwoSections(content)) {
    const match = /^(CUT-[A-Z0-9-]+)\s*(?:[·｜|]\s*)?(.*)$/iu.exec(section.heading.trim());
    if (match?.[1] === undefined) continue;
    const id = match[1].toLocaleUpperCase();
    const title = match[2]?.trim() || id;
    const fields = bulletFields(section.body);
    const rawSource = firstField(fields, "来源");
    const sourceId = rawSource?.match(/(?:GROUP|MOTION|SHOT|IMG)-[A-Z0-9-]+/iu)?.[0]?.toLocaleUpperCase();
    const sourcePath = rawSource?.split(/[·｜|]/u).at(-1)?.trim();
    const inSeconds = parseNumericSeconds(firstField(fields, "入点")) ?? 0;
    const outSeconds = parseNumericSeconds(firstField(fields, "出点"));
    const explicitDuration = parseNumericSeconds(firstField(fields, "时长"));
    const durationSeconds = explicitDuration !== undefined && explicitDuration > 0
      ? explicitDuration
      : outSeconds !== undefined && outSeconds > inSeconds
        ? outSeconds - inSeconds
        : 4;
    const resolvedOut = outSeconds ?? inSeconds + durationSeconds;
    const sound = firstField(fields, "声音");

    const subtitles: DramaCutSubtitle[] = [];
    const screenTexts: DramaCutScreenText[] = [];
    const audioCues: DramaCutAudioCue[] = [];

    for (const [key, val] of fields) {
      if (/^字幕(?:\s*\d+)?$/u.test(key)) {
        const numbered = key !== "字幕";
        const subtitle = parseCutSubtitle(val, numbered, numbered ? undefined : fields.get("字幕时间"), cursor, durationSeconds);
        if (subtitle !== undefined) subtitles.push(subtitle);
      } else if (/^画面文字(?:\s*\d+)?$/u.test(key)) {
        const range = parseTimeRange(val);
        if (range?.text !== undefined) {
          screenTexts.push({
            startSeconds: cursor + range.start,
            endSeconds: cursor + Math.max(range.end, range.start + 0.1),
            text: range.text
          });
        }
      } else if (/^(?:音效|配音|配乐|环境声|BGM)(?:\s*\d+)?$/iu.test(key)) {
        const kind: DramaCutAudioCue["kind"] = key.startsWith("配音")
          ? "voice"
          : /^(?:配乐|环境声|BGM)/iu.test(key) ? "bgm" : "sfx";
        const range = parseTimeRange(val);
        if (range?.text !== undefined) {
          audioCues.push({
            kind,
            startSeconds: cursor + range.start,
            endSeconds: cursor + range.end,
            label: range.text
          });
        } else {
          const voiceStart = kind === "voice" ? /^(-?(?:[0-9]*\.[0-9]+|[0-9]+))\s/u.exec(val)?.[1] : undefined;
          const at = voiceStart !== undefined ? Number(voiceStart) : parseNumericSeconds(val) ?? 0;
          audioCues.push({ kind, startSeconds: cursor + at, label: val });
        }
      }
    }

    const index = cuts.length + 1;
    const numMatch = /(\d+)$/u.exec(id);
    const label = numMatch?.[1] ? numMatch[1].slice(-2) : String(index).padStart(2, "0");
    cuts.push({
      id,
      index,
      label,
      title,
      sourceId,
      sourcePath,
      inSeconds,
      outSeconds: resolvedOut,
      startSeconds: cursor,
      durationSeconds,
      sound,
      subtitles,
      screenTexts,
      audioCues
    });
    cursor += durationSeconds;
  }

  if (cuts.length === 0) return undefined;
  return {
    path,
    targetSeconds,
    aspectSpec,
    loudness,
    totalSeconds: cursor > 0 ? cursor : targetSeconds ?? 0,
    cuts
  };
}
