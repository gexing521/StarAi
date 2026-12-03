import type { ChangelogEntry } from "./changelog.js";

export const zhTWEntries: ChangelogEntry[] = [
  {
    version: "0.0.5",
    highlights: [
      "新對話預設使用目標模式，完成、停止或移除任務後維持目標模式並直接呈現最終總結，精簡底部執行狀態列僅在需要介入時顯示；臨時對話與專案外目錄連結支援直接在系統檔案管理員中開啟、定位與複製路徑。",
      "升級 Computer Use 桌面控制：支援啟動應用程式、介面編號標註（SoM）、高解析度座標對應與 Windows 提權引導，為 Windows 與 macOS 加入擬人曲線滑鼠移動，並強化 macOS Chrome/Electron 網頁無障礙讀取與截圖權限診斷。",
    ],
  },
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
