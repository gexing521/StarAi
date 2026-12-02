import type { ChangelogEntry } from "./changelog.js";

export const zhTWEntries: ChangelogEntry[] = [
  {
    version: "0.0.4",
    highlights: [
      "支援在整個聊天區域拖放上傳檔案，Markdown 大檔案預覽自動算繪內嵌圖片，檔案管理員新增專案搜尋並將預覽上限提升至 20 MiB。",
      "內建 OpenCode 主題並最佳化側邊欄與推理檔位滑桿動效；StarAI Claude 群組預設推理檔位設為 medium，新建任務自動歸入目前對話所在專案。",
    ],
  },
  {
    version: "0.0.3",
    highlights: [
      "新增免費的網路搜尋和網頁擷取。可直接在對話中搜尋資料、讀取公開網頁內文，無須設定搜尋金鑰。",
    ],
  },
  {
    version: "0.0.2",
    highlights: [
      "新對話沿用最近對話的群組和模型，可直接在輸入欄切換專案。",
      "本機記憶預設開啟，AI 寫入仍須另行授權，已儲存的偏好設定維持不變。",
    ],
  },
  {
    version: "0.0.1",
    date: "2026-11-26",
    highlights: [
      "登入 StarAI 後即可依服務和計費群組選擇模型，新對話預設使用全自動模式。",
    ],
  },
];
