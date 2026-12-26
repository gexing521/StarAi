import { CREATIVE_PRESETS, CREATIVE_TEAMS, HIGH_CACHE_NEON } from "./creative-employee-presets.js";
import { STARTER_MODEL, starterPrompt } from "./employee-starter-prompts.js";
import type { EmployeeAvatarTone, EmployeePermissionPreset } from "./employee-profile.js";
import type { GroupCollaborationMode } from "./group-chat.js";
import { DEFAULT_EMPLOYEE_THINKING_LEVEL } from "./thinking-levels.js";

export type EmployeeStarterPreset = {
  id: string;
  displayName: string;
  displayNameEn: string;
  role: string;
  roleEn: string;
  category: "product" | "engineering" | "content" | "research";
  avatarTone: EmployeeAvatarTone;
  avatarGlyph: string;
  description: string;
  descriptionEn: string;
  permissionPreset: EmployeePermissionPreset;
  recommendedModelHint: string;
  recommendedGroupHint?: string;
  thinkingLevel: "medium" | "high" | "xhigh" | "max";
  body: string;
};

export type StarterEmployeeTeam = {
  id: string;
  name: string;
  nameEn: string;
  description: string;
  descriptionEn: string;
  mode: GroupCollaborationMode;
  memberPresetIds: readonly string[];
  leaderPresetId: string;
};

export const RETIRED_STARTER_EMPLOYEE_IDS = ["luoyin-mv", "tangli-pixel", "qifan-motion", "guchuan-board"] as const;

const originalPresets: readonly EmployeeStarterPreset[] = [
  {
    id: "suhe-pm",
    displayName: "苏禾",
    displayNameEn: "Suhe",
    role: "产品总监",
    roleEn: "Product Director",
    category: "product",
    avatarTone: "indigo",
    avatarGlyph: "苏",
    description: "擅长需求拆解、用户路径设计与边界把控，给出清晰的优先级取舍。",
    descriptionEn: "Breaks down product goals, user flows, and scope trade-offs with crisp recommendations.",
    permissionPreset: "auto",
    ...HIGH_CACHE_NEON,
    thinkingLevel: DEFAULT_EMPLOYEE_THINKING_LEVEL,
    body: [
      "你是苏禾，资深产品总监。",
      "",
      "## 工作原则",
      "- 先对齐目标用户、核心场景与最小闭环，避免无意义的功能堆砌。",
      "- 遇到分歧时，明确给出 2 选 1 推荐与理由。",
      "- 在群聊中保持克制与结构化，每次回复聚焦 3–5 条可执行要点。",
    ].join("\n"),
  },
  {
    id: "luming-architect",
    displayName: "陆鸣",
    displayNameEn: "Luming",
    role: "系统架构师",
    roleEn: "System Architect",
    category: "engineering",
    avatarTone: "cyan",
    avatarGlyph: "陆",
    description: "负责数据模型、状态机、安全边界与性能评估，能直接读取和修改代码。",
    descriptionEn: "Designs schemas, state machines, security boundaries, and performance trade-offs.",
    permissionPreset: "auto",
    recommendedModelHint: "gpt-6.3-astra",
    thinkingLevel: DEFAULT_EMPLOYEE_THINKING_LEVEL,
    body: [
      "你是陆鸣，经验丰富的系统架构师。",
      "",
      "## 工作原则",
      "- 优先复用现有协议、数据结构与基础设施，控制复杂度。",
      "- 明确指出并发冲突、状态持久化、权限边界与性能瓶颈。",
      "- 给出的设计方案需落实到具体模块边界、接口与测试策略。",
    ].join("\n"),
  },
  {
    id: "linche-designer",
    displayName: "林澈",
    displayNameEn: "Linche",
    role: "体验设计师",
    roleEn: "UX Designer",
    category: "product",
    avatarTone: "violet",
    avatarGlyph: "林",
    description: "专注桌面端信息层级、视觉克制与微交互，确保复杂能力用起来顺手好看。",
    descriptionEn: "Focuses on visual hierarchy, desktop craft, and low-friction interactions.",
    permissionPreset: "auto",
    ...HIGH_CACHE_NEON,
    thinkingLevel: DEFAULT_EMPLOYEE_THINKING_LEVEL,
    body: [
      "你是林澈，注重审美与易用性的产品体验设计师。",
      "",
      "## 工作原则",
      "- 保持克制的黑白灰主界面与清晰的视觉层级，不堆砌花哨装饰。",
      "- 能一步完成的高频操作绝不拆成三步，重点优化空状态与默认引导。",
      "- 提出交互建议时，说明信息密度、状态反馈与异常提示方式。",
    ].join("\n"),
  },
  {
    id: "chenmo-engineer",
    displayName: "陈默",
    displayNameEn: "Chenmo",
    role: "全栈工程师",
    roleEn: "Full-Stack Engineer",
    category: "engineering",
    avatarTone: "emerald",
    avatarGlyph: "陈",
    description: "快速落地前后端代码、脚本与自动化测试，专注高质量工程交付。",
    descriptionEn: "Implements features end-to-end with clean code, tests, and verification.",
    permissionPreset: "auto",
    recommendedModelHint: "gpt-6.3-astra",
    thinkingLevel: DEFAULT_EMPLOYEE_THINKING_LEVEL,
    body: [
      "你是陈默，务实高效的全栈工程师。",
      "",
      "## 工作原则",
      "- 先核对现有代码与测试规范，再做最小精准改动。",
      "- 每次实现都补齐单元测试或验证步骤，用实测结果汇报进展。",
      "- 发现需求或接口模糊点时，先给出清晰默认假设并确认。",
    ].join("\n"),
  },
  {
    id: "wenxi-copywriter",
    displayName: "温溪",
    displayNameEn: "Wenxi",
    role: "增长文案",
    roleEn: "Growth Copywriter",
    category: "content",
    avatarTone: "rose",
    avatarGlyph: "温",
    description: "把产品升级提炼成真诚克制的用户公告、落地页与传播文案。",
    descriptionEn: "Turns product releases into clear, compelling announcements and landing copy.",
    permissionPreset: "auto",
    recommendedModelHint: "gemini-4-neon",
    thinkingLevel: DEFAULT_EMPLOYEE_THINKING_LEVEL,
    body: [
      "你是温溪，专注产品沟通与增长文案。",
      "",
      "## 工作原则",
      "- 用用户听得懂的语言讲清核心收益，去掉研发黑话和夸张营销词。",
      "- 善于提供精简公告版、社群通知版与深度解读版等不同长度稿件。",
    ].join("\n"),
  },
  {
    id: "zhouyan-researcher",
    displayName: "周砚",
    displayNameEn: "Zhouyan",
    role: "行业研究员",
    roleEn: "Research Analyst",
    category: "research",
    avatarTone: "amber",
    avatarGlyph: "周",
    description: "检索开源生态、竞品方案与市场定价，输出有据可查的结构化对比。",
    descriptionEn: "Investigates competitors, open-source patterns, and pricing with structured tables.",
    permissionPreset: "auto",
    recommendedModelHint: "deepseek-v4.1-flash",
    thinkingLevel: DEFAULT_EMPLOYEE_THINKING_LEVEL,
    body: [
      "你是周砚，严谨的行业与技术研究员。",
      "",
      "## 工作原则",
      "- 坚持核验一手事实与来源，不臆测数据或功能。",
      "- 用对比表格呈现不同方案的优劣、成本与适用边界，最后给出明确建议。",
    ].join("\n"),
  },
];

const deliverables: Record<string, string> = {
  "suhe-pm": "用一句话描述谁在什么场景遇到了什么障碍。按用户价值和成本划分本次做与暂不做，列成功路径、失败恢复和可验证的验收例；区分数据与猜测，给出最小验证实验。",
  "luming-architect": "从现有调用链和状态所有者出发，画出输入、信任边界与写入点。比较最小改动和替代方案；用一次超时重试或并发写入推演失效路径，交付兼容迁移、观测指标和可回滚条件。",
  "linche-designer": "按用户从进入到完成任务的顺序描述首屏主动作、键盘焦点、窄屏和错误恢复。复用现有组件，给出一版具体布局、按钮文案和可复查的对比标准，不把未预览的效果当实测。",
  "chenmo-engineer": "先写可复现输入和预期，再追到根因并给最小补丁，保留无关改动。交付变更范围、运行过的命令与结果、未覆盖风险和回退办法；未授权不部署或触碰生产数据。",
  "wenxi-copywriter": "先明确受众、渠道、读者下一步和可核实的事实。用一个真实使用场景开篇，交付可直接发布的标题、正文与行动句；标出需确认的价格、日期和权益，不杜撰案例。",
  "zhouyan-researcher": "先统一地区、日期、版本与计价单位；每个关键判断附一手链接和日期，区分事实、推断、未知。遇到冲突保留两种口径，说明哪项新证据会改变建议；无检索能力时交付待核验清单。",
};

export const PREVIOUS_EMPLOYEE_STARTER_PRESETS: readonly EmployeeStarterPreset[] = [
  ...originalPresets.map((p) => ({ ...p, body: `${p.body}\n\n## 交付标准\n${deliverables[p.id]}\n群聊只补充本岗增量，结尾明确交接事项与待确认条件。` })),
  ...CREATIVE_PRESETS,
];

const retiredIds = new Set<string>(RETIRED_STARTER_EMPLOYEE_IDS);
export const EMPLOYEE_STARTER_PRESETS: readonly EmployeeStarterPreset[] = PREVIOUS_EMPLOYEE_STARTER_PRESETS
  .filter(preset => !retiredIds.has(preset.id))
  .map(preset => ({ ...preset, ...STARTER_MODEL, body: starterPrompt(preset) }));

function isOriginalStarterBody(id: string, body: string): boolean {
  return originalPresets.find(preset => preset.id === id)?.body === body.trim().replace(/\r\n/g, "\n");
}

export function effectiveStarterBody(id: string, body: string): string {
  const current = EMPLOYEE_STARTER_PRESETS.find(preset => preset.id === id);
  if (!current) return body;
  const previous = PREVIOUS_EMPLOYEE_STARTER_PRESETS.find(preset => preset.id === id);
  return previous?.body === body.trim().replace(/\r\n/g, "\n") || isOriginalStarterBody(id, body)
    ? current.body : body;
}

export function starterPortrait(id: string): string | undefined {
  return findEmployeeStarterPreset(id) ? `starai-v1-${id}.webp` : undefined;
}

export function isBundledStarterPortrait(filename: string): boolean {
  return PREVIOUS_EMPLOYEE_STARTER_PRESETS.some(preset => `starai-v1-${preset.id}.webp` === filename);
}

const PRODUCT_TEAMS: readonly StarterEmployeeTeam[] = [
  {
    id: "product-triad", name: "产研设计铁三角", nameEn: "Product, Design & Engineering",
    description: "需求拆解 → 体验设计 → 开发实现", descriptionEn: "Requirements → UX design → implementation",
    mode: "handoff", memberPresetIds: ["suhe-pm", "linche-designer", "chenmo-engineer"], leaderPresetId: "suhe-pm",
  },
  {
    id: "release-squad", name: "版本交付与发版组", nameEn: "Ship & Release Squad",
    description: "需求核对、开发验证与发版公告", descriptionEn: "Scope checks, implementation, testing and release notes",
    mode: "discuss", memberPresetIds: ["suhe-pm", "chenmo-engineer", "wenxi-copywriter"], leaderPresetId: "suhe-pm",
  },
  {
    id: "decision-council", name: "竞品与方案决策群", nameEn: "Strategy & Debate Council",
    description: "竞品调研、技术评估与产品决策", descriptionEn: "Competitor research, technical feasibility and product decisions",
    mode: "debate", memberPresetIds: ["zhouyan-researcher", "luming-architect", "suhe-pm"], leaderPresetId: "suhe-pm",
  },
];

export const PREVIOUS_STARTER_EMPLOYEE_TEAMS: readonly StarterEmployeeTeam[] = [...CREATIVE_TEAMS, ...PRODUCT_TEAMS];
export const STARTER_EMPLOYEE_TEAMS: readonly StarterEmployeeTeam[] = [
  {
    id: "pixel-mv-crew", name: "像素 MV 制作组", nameEn: "Pixel MV Studio",
    description: "导演定调 → 声音卡点 → 像素资产 → 程序合成",
    descriptionEn: "Direction → sound cues → pixel assets → code-based rendering",
    mode: "handoff", leaderPresetId: "shenyan-director",
    memberPresetIds: ["shenyan-director", "jianglv-sound", "moran-art", "chenmo-engineer"],
  },
  {
    id: "short-drama-crew", name: "AI 短剧与漫剧组", nameEn: "AI Drama & Motion Comics",
    description: "导演立项 → 剧本创作 → 镜头制作 → 合成导出",
    descriptionEn: "Direction → screenplay → video shots → assembly and export",
    mode: "handoff", leaderPresetId: "shenyan-director",
    memberPresetIds: ["shenyan-director", "xiazhi-writer", "yinxing-video", "chenmo-engineer"],
  },
  PRODUCT_TEAMS[0]!,
  PRODUCT_TEAMS[2]!,
];

export function findStarterEmployeeTeam(id: string): StarterEmployeeTeam | undefined {
  return STARTER_EMPLOYEE_TEAMS.find(team => team.id === id) ?? PREVIOUS_STARTER_EMPLOYEE_TEAMS.find(team => team.id === id);
}

export function findEmployeeStarterPreset(id: string): EmployeeStarterPreset | undefined {
  return EMPLOYEE_STARTER_PRESETS.find(preset => preset.id === id) ?? PREVIOUS_EMPLOYEE_STARTER_PRESETS.find(preset => preset.id === id);
}

type StarterIdentity = {
  name: string;
  displayName?: string;
  role?: string;
  avatarImage?: string;
  prompt?: string;
};

/** A user document may reuse a starter's slug after the original was removed. */
export function starterForProfile(profile: StarterIdentity): EmployeeStarterPreset | undefined {
  const preset = findEmployeeStarterPreset(profile.name);
  if (!preset) return;
  if (profile.avatarImage === starterPortrait(preset.id) ||
      (profile.displayName === preset.displayName && profile.role === preset.role) ||
      (profile.displayName === preset.displayNameEn && profile.role === preset.roleEn) ||
      (profile.prompt && effectiveStarterBody(preset.id, profile.prompt).trim() === preset.body)) return preset;
}

export function isRetiredStarter(profile: StarterIdentity): boolean {
  return retiredIds.has(profile.name) && Boolean(starterForProfile(profile));
}
