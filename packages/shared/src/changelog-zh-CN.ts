import type { ChangelogEntry } from "./changelog.js";

export const zhCNEntries: ChangelogEntry[] = [
  {
    version: "0.0.5",
    highlights: [
      "新会话默认使用目标模式，完成、停止或移除任务后保持目标模式并直接呈现最终总结，精简底部运行状态栏仅在需要介入时展示；临时会话和项目外目录链接支持直接在系统文件管理器中打开、定位和复制路径。",
      "升级 Computer Use 桌面控制：支持应用启动、界面编号标注（SoM）、高分屏坐标映射与 Windows 提权引导，为 Windows 与 macOS 加入拟人曲线鼠标移动，并增强 macOS Chrome/Electron 网页无障碍读取与截屏权限诊断。",
    ],
  },
  {
    version: "0.0.4",
    highlights: [
      "支持全聊天区域拖拽上传文件，Markdown 大文件预览支持自动渲染内联图片，文件管理器新增项目搜索并将预览上限提升至 20 MiB。",
      "内置 OpenCode 主题并优化侧边栏与推理档位滑条动效；StarAI Claude 分组默认推理档位设为 medium，新建任务自动归入当前会话所在项目。",
    ],
  },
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
