import type { ChangelogEntry } from "./changelog.js";

export const zhCNEntries: ChangelogEntry[] = [
  {
    version: "0.0.3",
    highlights: [
      "新增免费的网络搜索和网页抓取。在对话中即可搜索资料、读取公开网页正文，无需配置搜索密钥。",
    ],
  },
  {
    version: "0.0.2",
    highlights: [
      "新对话沿用最近会话的分组和模型，可直接在输入栏切换项目。",
      "本地记忆默认开启，AI 写入仍需单独授权，已保存的偏好保持不变。",
    ],
  },
  {
    version: "0.0.1",
    date: "2026-11-26",
    highlights: [
      "登录 StarAI 后即可按服务和计费分组选择模型，新对话默认使用全自动模式。",
    ],
  },
];
