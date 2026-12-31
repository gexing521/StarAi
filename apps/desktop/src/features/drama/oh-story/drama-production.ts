// Adapted from zenstory-ai/oh-story-dsh@30ed909 (MIT). See LICENSE.
import { levelTwoSections, bulletFields, firstField, quoteUnderHeading, seconds } from "./markdown";
import { screenplayTargets, sourceKeys, validateProductionProtocol } from "./diagnostics";

export type DramaProductionSection = "overview" | "shots" | "assets" | "tasks" | "sequence" | "canvas";

export type DramaAssetKind = "character" | "scene" | "prop" | "state" | "unknown";
export const PRODUCTION_PROTOCOL_VERSION = "short-drama/v1";

export interface DramaProductionDiagnostic {
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly path: string;
  readonly offset: number;
  readonly line: number;
  readonly targetId?: string | undefined;
  readonly reference?: string;
}

export interface DramaDocumentTarget {
  readonly path: string;
  readonly offset: number;
  readonly id: string;
}

export interface DramaMotionGroup {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly offset: number;
  readonly memberMotionIds: readonly string[];
  readonly memberShotIds: readonly string[];
  readonly durationSeconds?: number | undefined;
  readonly reason?: string | undefined;
  readonly prompt?: string | undefined;
}

export interface DramaMusicPrompt {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly offset: number;
  readonly range?: string | undefined;
  readonly purpose?: string | undefined;
  readonly mood?: string | undefined;
  readonly avoid?: string | undefined;
  readonly prompt?: string | undefined;
}

export interface DramaShot {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly offset: number;
  readonly source?: string | undefined;
  /** Screenplay scene IDs named by 来源, in document order; empty when the field names none. */
  readonly sceneIds: readonly string[];
  readonly durationSeconds?: number | undefined;
  readonly purpose?: string | undefined;
  readonly shotSpec?: string | undefined;
  readonly start?: string | undefined;
  readonly end?: string | undefined;
  readonly references: readonly string[];
  readonly keyframePrompt?: string | undefined;
  readonly motion?: DramaMotionPrompt | undefined;
  readonly group?: DramaMotionGroup | undefined;
}

export interface DramaAsset {
  readonly id: string;
  readonly title: string;
  readonly kind: DramaAssetKind;
  readonly path: string;
  readonly offset: number;
  readonly purpose?: string | undefined;
  readonly reference?: string | undefined;
  readonly prompt?: string | undefined;
}

export interface DramaMotionPrompt {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly offset: number;
  readonly shotId?: string | undefined;
  readonly durationSeconds?: number | undefined;
  readonly startFrame?: string | undefined;
  readonly end?: string | undefined;
  readonly prompt?: string | undefined;
}

export interface DramaVisualAsset {
  readonly id: string;
  readonly title: string;
  readonly kind: DramaAssetKind;
  readonly path: string;
  readonly offset: number;
  readonly description: string;
  readonly stableId: boolean;
  readonly declaredId?: string | undefined;
}

export interface DramaEpisodeProduction {
  readonly protocolVersion: typeof PRODUCTION_PROTOCOL_VERSION;
  readonly episodeDirectory: string;
  readonly shots: readonly DramaShot[];
  readonly assets: readonly DramaAsset[];
  readonly visualAssets: readonly DramaVisualAsset[];
  readonly motions: readonly DramaMotionPrompt[];
  readonly groups: readonly DramaMotionGroup[];
  readonly music: readonly DramaMusicPrompt[];
  readonly targets: ReadonlyMap<string, DramaDocumentTarget>;
  readonly documentPaths: readonly string[];
  readonly diagnostics: readonly DramaProductionDiagnostic[];
}

export function parseEpisodeProduction(documents: Readonly<Record<string, string>>, episodeDirectory: string): DramaEpisodeProduction {
  const storyboardPath = `${episodeDirectory}/分镜.md`;
  const imagePromptPath = `${episodeDirectory}/图片提示词.md`;
  const videoPromptPath = `${episodeDirectory}/视频提示词.md`;
  const visualPath = `${episodeDirectory}/视觉设定.md`;
  const shots = parseStoryboard(storyboardPath, documents[storyboardPath] ?? "");
  const assets = parseImagePrompts(imagePromptPath, documents[imagePromptPath] ?? "");
  const motions = parseVideoPrompts(videoPromptPath, documents[videoPromptPath] ?? "");
  const rawGroups = parseVideoGroups(videoPromptPath, documents[videoPromptPath] ?? "");
  const music = parseMusicPrompts(videoPromptPath, documents[videoPromptPath] ?? "");
  const visualAssets = parseVisualAssets(visualPath, documents[visualPath] ?? "");
  const motionById = new Map(motions.map((motion) => [motion.id, motion] as const));
  const motionByShot = new Map(motions.flatMap((motion) => motion.shotId === undefined ? [] : [[motion.shotId, motion] as const]));
  const groups = rawGroups.map((group): DramaMotionGroup => {
    const resolvedShots = new Set<string>(group.memberShotIds);
    for (const memberId of group.memberMotionIds) {
      const shotId = motionById.get(memberId)?.shotId;
      if (shotId !== undefined) resolvedShots.add(shotId);
    }
    return { ...group, memberShotIds: [...resolvedShots] };
  });
  const groupByShot = new Map<string, DramaMotionGroup>();
  for (const group of groups) {
    for (const shotId of group.memberShotIds) {
      if (!groupByShot.has(shotId)) groupByShot.set(shotId, group);
    }
  }
  const linkedShots = shots.map((shot) => ({
    ...shot,
    motion: motionByShot.get(shot.id),
    group: groupByShot.get(shot.id)
  }));
  const targets = new Map<string, DramaDocumentTarget>();
  for (const item of [...linkedShots, ...assets, ...motions, ...groups, ...music, ...visualAssets]) {
    targets.set(item.id, { path: item.path, offset: item.offset, id: item.id });
  }
  const screenplayPath = `${episodeDirectory}/剧本.md`;
  const scenes = screenplayTargets(screenplayPath, documents[screenplayPath] ?? "");
  for (const scene of scenes.values()) if (!targets.has(scene.id)) targets.set(scene.id, scene);
  for (const shot of linkedShots) {
    for (const id of sourceKeys(shot)) {
      const target = scenes.get(id.toUpperCase());
      if (target === undefined) continue;
      targets.set(id, target);
    }
  }
  const diagnostics = validateProductionProtocol({
    documents,
    scenes,
    episodeDirectory,
    shots: linkedShots,
    assets,
    visualAssets,
    motions,
    groups,
    music
  });
  return {
    protocolVersion: PRODUCTION_PROTOCOL_VERSION,
    episodeDirectory,
    shots: linkedShots,
    assets,
    visualAssets,
    motions,
    groups,
    music,
    targets,
    documentPaths: Object.keys(documents).filter((path) => path.startsWith(`${episodeDirectory}/`)),
    diagnostics
  };
}

export function parseStoryboard(path: string, content: string): DramaShot[] {
  return levelTwoSections(content).flatMap((section) => {
    const match = /^(SHOT-[A-Z0-9-]+)\s*(?:[·｜|]\s*)?(.*)$/iu.exec(section.heading.trim());
    if (match === null || match[1] === undefined) return [];
    const fields = bulletFields(section.body);
    const id = match[1].toLocaleUpperCase();
    const source = firstField(fields, "来源", "场次");
    const referenceText = [
      fields.get("图片提示词项"),
      fields.get("输入参考图"),
      fields.get("参考"),
      fields.get("关联资产")
    ].filter((value): value is string => value !== undefined && value !== "").join("；");
    return [{
      id,
      title: match[2]?.trim() || id,
      path,
      offset: section.offset,
      source,
      sceneIds: sourceSceneIds(source),
      durationSeconds: seconds(firstField(fields, "时长")),
      purpose: firstField(fields, "目的", "镜头目的"),
      shotSpec: firstField(fields, "景别/机位", "景别", "镜头规格"),
      start: firstField(fields, "起点", "起始"),
      end: firstField(fields, "终点", "结束"),
      references: splitReferences(referenceText),
      keyframePrompt: quoteUnderHeading(section.body, "首帧提示词") ?? quoteUnderHeading(section.body, "冻结关键帧提示词")
    }];
  });
}

export function parseImagePrompts(path: string, content: string): DramaAsset[] {
  return levelTwoSections(content).flatMap((section) => {
    const match = /^(IMG-[A-Z0-9-]+)\s*(?:[·｜|]\s*)?(.*)$/iu.exec(section.heading.trim());
    if (match === null || match[1] === undefined) return [];
    const fields = bulletFields(section.body);
    const id = match[1].toLocaleUpperCase();
    const title = match[2]?.trim() || id;
    return [{
      id,
      title,
      kind: inferAssetKind(`${id} ${title} ${firstField(fields, "用途") ?? ""}`),
      path,
      offset: section.offset,
      purpose: firstField(fields, "用途"),
      reference: firstField(fields, "参考", "参考约束"),
      prompt: quoteUnderHeading(section.body, "可复制提示词") ?? firstField(fields, "核心提示词", "可复制提示词")
    }];
  });
}

export function parseVideoPrompts(path: string, content: string): DramaMotionPrompt[] {
  return levelTwoSections(content).flatMap((section) => {
    const match = /^(MOTION-[A-Z0-9-]+)\s*(?:[·｜|]\s*)?(.*)$/iu.exec(section.heading.trim());
    if (match === null || match[1] === undefined) return [];
    const fields = bulletFields(section.body);
    const id = match[1].toLocaleUpperCase();
    const shotId = firstField(fields, "分镜", "镜头")?.match(/SHOT-[A-Z0-9-]+/iu)?.[0]?.toLocaleUpperCase();
    return [{
      id,
      title: match[2]?.trim() || id,
      path,
      offset: section.offset,
      shotId,
      durationSeconds: seconds(firstField(fields, "时长")),
      startFrame: firstField(fields, "起始帧", "开场画面", "起点"),
      end: firstField(fields, "终点", "动作过程", "结束"),
      prompt: quoteUnderHeading(section.body, "可复制提示词") ?? firstField(fields, "核心提示词", "可复制提示词")
    }];
  });
}

export function parseVideoGroups(path: string, content: string): DramaMotionGroup[] {
  return levelTwoSections(content).flatMap((section) => {
    const match = /^(GROUP-[A-Z0-9-]+)\s*(?:[·｜|]\s*)?(.*)$/iu.exec(section.heading.trim());
    if (match === null || match[1] === undefined) return [];
    const fields = bulletFields(section.body);
    const id = match[1].toLocaleUpperCase();
    const membersField = firstField(fields, "成员", "分镜", "镜头") ?? "";
    const memberMotionIds = [...new Set((membersField.match(/MOTION-[A-Z0-9-]+/giu) ?? []).map((item) => item.toLocaleUpperCase()))];
    const memberShotIds = [...new Set((membersField.match(/SHOT-[A-Z0-9-]+/giu) ?? []).map((item) => item.toLocaleUpperCase()))];
    return [{
      id,
      title: match[2]?.trim() || id,
      path,
      offset: section.offset,
      memberMotionIds,
      memberShotIds,
      durationSeconds: seconds(firstField(fields, "时长")),
      reason: firstField(fields, "理由", "合生理由"),
      prompt: quoteUnderHeading(section.body, "可复制提示词") ?? firstField(fields, "核心提示词", "可复制提示词")
    }];
  });
}

export function parseMusicPrompts(path: string, content: string): DramaMusicPrompt[] {
  return levelTwoSections(content).flatMap((section) => {
    const match = /^(MUSIC-[A-Z0-9-]+)\s*(?:[·｜|]\s*)?(.*)$/iu.exec(section.heading.trim());
    if (match === null || match[1] === undefined) return [];
    const fields = bulletFields(section.body);
    const id = match[1].toLocaleUpperCase();
    return [{
      id,
      title: match[2]?.trim() || id,
      path,
      offset: section.offset,
      range: firstField(fields, "区间", "覆盖区间"),
      purpose: firstField(fields, "剧情作用", "用途"),
      mood: firstField(fields, "情绪与乐器", "曲风", "风格"),
      avoid: firstField(fields, "禁用", "避免"),
      prompt: quoteUnderHeading(section.body, "可复制提示词") ?? firstField(fields, "核心提示词", "可复制提示词")
    }];
  });
}

export function parseVisualAssets(path: string, content: string): DramaVisualAsset[] {
  return levelTwoSections(content).flatMap((section) => {
    const match = /^(人物|角色|造型|地点|场景|道具|状态)\s*[·｜|:：]\s*(.+)$/u.exec(section.heading.trim());
    if (match === null || match[1] === undefined || match[2] === undefined) return [];
    const title = match[2].trim();
    if (title === "") return [];
    const fields = bulletFields(section.body);
    const declaredId = firstField(fields, "ID", "资产 ID", "资产ID")?.trim().toLocaleUpperCase();
    const stableId = declaredId !== undefined && /^VISUAL-[A-Z0-9-]+$/u.test(declaredId);
    const id = stableId ? declaredId : `VISUAL-${slug(`${match[1]}-${title}`)}`;
    return [{ id, title, kind: inferAssetKind(`${match[1]} ${title}`), path, offset: section.offset, description: section.body.trim(), stableId, declaredId }];
  });
}

/** Known episode production target IDs for matching workspace media paths (longest first). */
export function productionKnownTargets(production: DramaEpisodeProduction): string[] {
  return [
    ...production.shots.map((shot) => shot.id),
    ...production.assets.map((asset) => asset.id),
    ...production.visualAssets.map((asset) => asset.id),
    ...production.motions.map((motion) => motion.id),
    ...production.groups.map((group) => group.id),
    ...production.music.map((item) => item.id)
  ].sort((left, right) => right.length - left.length);
}

export function productionCompleteness(shot: DramaShot): {
  readonly keyframe: boolean;
  readonly motion: boolean;
  readonly references: boolean;
  readonly complete: boolean;
} {
  const keyframe = Boolean(shot.keyframePrompt?.trim());
  const motion = Boolean(shot.motion?.prompt?.trim() ?? shot.group?.prompt?.trim());
  const references = shot.references.length > 0;
  return { keyframe, motion, references, complete: keyframe && motion };
}

function splitReferences(value: string | undefined): string[] {
  if (value === undefined || value.trim() === "") return [];
  const ids: string[] = [];
  for (const segment of value.split(/[;；]/u)) {
    const known = segment.match(/(?:IMG|SHOT|MOTION|GROUP|MUSIC)-[A-Z0-9-]+/giu);
    if (known !== null && known.length > 0) {
      ids.push(...known.map((id) => id.toLocaleUpperCase()));
      continue;
    }
    const refs = segment.match(/REF-[A-Z0-9-]+/giu);
    if (refs !== null && refs.length > 0) {
      ids.push(...refs.map((id) => id.toLocaleUpperCase()));
    }
  }
  return [...new Set(ids)];
}

function inferAssetKind(value: string): DramaAssetKind {
  if (/(人物|角色|外貌|造型(?!状态)|character|portrait|sheet)/iu.test(value)) return "character";
  if (/(地点|场景|环境|空间布局|空镜|外景|内景|礼堂|草坪|宴会|布局|走廊|房间|大厅|scene|location|corridor|room|plate)/iu.test(value)) return "scene";
  if (/(道具|物件|主体|prop|object)/iu.test(value)) return "prop";
  if (/(造型状态|状态|state|look)/iu.test(value)) return "state";
  return "unknown";
}

function slug(value: string): string {
  return value.trim().toLocaleUpperCase().replace(/[^\p{Letter}\p{Number}]+/gu, "-").replace(/^-|-$/gu, "") || "ITEM";
}

// Drama Skills 0.6.5 (#100): 来源 starts with a screenplay scene ID and may
// continue with a short quote or further IDs joined by 、. The ID shape is the
// one creator_markdown_check.py uses; the checker additionally requires the
// field to *start* with an ID, which the workbench leaves to it — here an ID
// anywhere in the field still navigates.
export function sourceSceneIds(source: string | undefined): string[] {
  if (source === undefined) return [];
  return [...new Set([...source.matchAll(/(?:[A-Za-z0-9]+-)+SC[0-9]+/gu)].map((match) => match[0]))];
}

export type EpisodeAssetEntry =
  | { readonly kind: "prompt"; readonly asset: DramaAsset; readonly visual?: DramaVisualAsset | undefined }
  | { readonly kind: "visual"; readonly asset: DramaVisualAsset };

const ASSET_TITLE_SUFFIX_RE = /(?:角色板|场景板|道具板|设定板|造型板|定妆板|参考板|三视图|设定图|道具图|参考图|角色图|场景图|定妆图|造型图|状态图|空镜|立绘|视角|\s*(?:sheet|plate|reference|ref))$/iu;

export function normalizeAssetTitle(title: string): string {
  let value = title.trim()
    .replace(/（[^）]*）|\([^)]*\)|《[^》]*》/gu, "")
    .replace(/[·｜|\-_\s]+/gu, "")
    .toLocaleLowerCase();
  for (;;) {
    const stripped = value.replace(ASSET_TITLE_SUFFIX_RE, "");
    if (stripped === value || stripped === "") break;
    value = stripped;
  }
  return value;
}

function visualMatchesPromptAsset(visual: DramaVisualAsset, asset: DramaAsset): boolean {
  if (asset.title === visual.title) return true;
  if (visual.description.toLocaleUpperCase().includes(asset.id)) return true;
  const assetStem = normalizeAssetTitle(asset.title);
  const visualStem = normalizeAssetTitle(visual.title);
  if (assetStem === "" || visualStem === "") return false;
  if (assetStem === visualStem) return true;
  if (visualStem.length >= 2 && assetStem.startsWith(visualStem)) {
    return asset.kind === visual.kind
      || (visual.kind === "character" && (asset.kind === "state" || asset.kind === "unknown"))
      || (asset.kind === "character" && visual.kind === "state");
  }
  return false;
}

/**
 * Merge IMG-* image prompt entries with VISUAL-* setting entries without duplicating
 * the same character, location, or prop (e.g. `江晨角色板` + `江晨`).
 */
export function deduplicateEpisodeAssets(production: DramaEpisodeProduction): EpisodeAssetEntry[] {
  const matchedVisualIds = new Set<string>();
  const promptEntries: EpisodeAssetEntry[] = production.assets.map((asset) => {
    let primaryVisual: DramaVisualAsset | undefined;
    for (const visual of production.visualAssets) {
      if (visualMatchesPromptAsset(visual, asset)) {
        matchedVisualIds.add(visual.id);
        if (primaryVisual === undefined) primaryVisual = visual;
      }
    }
    return { kind: "prompt", asset, visual: primaryVisual };
  });
  const visualEntries: EpisodeAssetEntry[] = production.visualAssets
    .filter((visual) => !matchedVisualIds.has(visual.id))
    .map((visual) => ({ kind: "visual", asset: visual }));
  return [...promptEntries, ...visualEntries];
}

export function targetDisplayName(
  production: DramaEpisodeProduction | undefined,
  id: string,
  documents?: Readonly<Record<string, string>>
): string {
  if (production === undefined) return id;
  const matched = production.shots.find((item) => item.id === id)?.title
    ?? production.assets.find((item) => item.id === id)?.title
    ?? production.visualAssets.find((item) => item.id === id)?.title
    ?? production.motions.find((item) => item.id === id)?.title
    ?? production.groups.find((item) => item.id === id)?.title
    ?? production.music.find((item) => item.id === id)?.title;
  if (matched !== undefined) return matched;
  const screenplay = documents?.[`${production.episodeDirectory}/剧本.md`];
  if (screenplay !== undefined) {
    const heading = new RegExp(`^##\\s+${id.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?:\\s*[·｜|]?\\s*(.*))?$`, "imu").exec(screenplay)?.[1]?.trim();
    if (heading) return heading;
  }
  return id;
}
