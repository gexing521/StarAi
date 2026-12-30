export const historyEn = {
  groupChat: {
    warnings: {
      modelFallback: "Assigned model unavailable. Using the session model.", noVision: "This model cannot see images.",
      imageUnavailable: "Some images are missing or over the limit.", fileUnavailable: "Some files could not be read. Paste the relevant text.",
      sessionUnavailable: "Some linked chats could not be included.", excerptLimited: "Only part of the referenced content was included.",
    },
    toolsEnded: "Tool calls ended",
    failures: {
      empty: "The model returned no text. Try again.", unavailable: "Check the model settings and sign-in status.",
      rateLimit: "Too many requests. Try again later.", context: "The model's context limit was reached. Split the task into smaller steps.",
      inputLimit: "This request exceeds the group input budget. Check group memory settings or reduce attachments.",
      toolContext: "The tool request is too large for this turn. Split the deliverable into smaller parts.",
      outputLimit: "The model ran out of output tokens. Check existing work and continue in smaller steps.",
      toolLimit: "This reply reached its tool limit. Check which steps are complete before continuing.",
      invalidTool: "The model returned an invalid tool call. This batch was not run.",
      timeout: "The model timed out. Check previous results before continuing.",
      interrupted: "The model connection was interrupted. Check previous results before continuing.",
      failed: "This agent could not reply. Try again.",
    },
    header: { runningStatus: "Discussing…" },
    message: { routeReason: "Reason: {{reason}}", citationsLabel: "Knowledge citations" },
    routines: {
      targetMissing: "The target conversation is unavailable. Choose another local conversation before resuming.",
      targetLabel: "Target conversation",
      chooseSession: "Choose a conversation",
      noSessions: "No local conversations available",
      rebindHint: "Saving a new target keeps this task paused. Resume it when you’re ready.",
    },
  },
} as const;

export const historyZhCN = {
  groupChat: {
    warnings: {
      modelFallback: "指定模型不可用，已改用会话模型。", noVision: "当前模型无法查看图片。",
      imageUnavailable: "部分图片缺失或超出限制。", fileUnavailable: "部分文件无法读取，请粘贴相关内容。",
      sessionUnavailable: "部分引用会话未能载入。", excerptLimited: "仅载入了部分引用内容。",
    },
    toolsEnded: "工具调用已结束",
    failures: {
      empty: "模型未返回文字，请重试。", unavailable: "请检查模型配置和登录状态。",
      rateLimit: "请求过于频繁，请稍后重试。", context: "已达到模型上下文上限，请分步处理。",
      inputLimit: "本次请求超过群聊输入预算。请检查群记忆设置或减少附件。",
      toolContext: "工具调用内容过长，无法放入本轮上下文。请拆分交付内容。",
      outputLimit: "模型输出已达上限，回复被截断。请检查已有成果，再分步继续。",
      toolLimit: "本次发言已达工具调用上限。请核对已完成的步骤后再继续。",
      invalidTool: "模型返回的工具调用格式有误，本批操作未执行。",
      timeout: "等待模型响应超时。请核对已有成果后再继续。",
      interrupted: "模型连接中断。请核对已有成果后再继续。",
      failed: "该成员暂时无法回复，请重试。",
    },
    header: { runningStatus: "讨论中…" },
    message: { routeReason: "安排理由：{{reason}}", citationsLabel: "引用知识" },
    routines: {
      targetMissing: "原会话已不可用，请编辑任务并选择其他本地会话后再恢复。",
      targetLabel: "目标会话",
      chooseSession: "选择会话",
      noSessions: "暂无可用的本地会话",
      rebindHint: "保存后任务仍会暂停，需要时请手动恢复。",
    },
  },
} as const;

export const historyZhTW = {
  groupChat: {
    warnings: {
      modelFallback: "指定模型無法使用，已改用對話模型。", noVision: "目前模型無法檢視圖片。",
      imageUnavailable: "部分圖片遺失或超出限制。", fileUnavailable: "部分檔案無法讀取，請貼上相關內容。",
      sessionUnavailable: "部分引用對話無法載入。", excerptLimited: "僅載入了部分引用內容。",
    },
    toolsEnded: "工具呼叫已結束",
    failures: {
      empty: "模型未回傳文字，請重試。", unavailable: "請檢查模型設定與登入狀態。",
      rateLimit: "請求過於頻繁，請稍後重試。", context: "已達模型上下文上限，請分步處理。",
      inputLimit: "本次請求超過群組輸入預算。請檢查群組記憶設定或減少附件。",
      toolContext: "工具呼叫內容過長，無法放入本輪上下文。請拆分交付內容。",
      outputLimit: "模型輸出已達上限，回覆遭截斷。請檢查已有成果，再分步繼續。",
      toolLimit: "本次發言已達工具呼叫上限。請確認已完成的步驟後再繼續。",
      invalidTool: "模型傳回的工具呼叫格式有誤，本批操作未執行。",
      timeout: "等待模型回應逾時。請確認已有成果後再繼續。",
      interrupted: "模型連線中斷。請確認已有成果後再繼續。",
      failed: "該成員暫時無法回覆，請重試。",
    },
    header: { runningStatus: "討論中…" },
    message: { routeReason: "安排理由：{{reason}}", citationsLabel: "引用知識" },
    routines: {
      targetMissing: "原對話已無法使用，請編輯任務並選擇其他本機對話後再恢復。",
      targetLabel: "目標對話",
      chooseSession: "選擇對話",
      noSessions: "暫無可用的本機對話",
      rebindHint: "儲存後任務仍會暫停，需要時請手動恢復。",
    },
  },
} as const;
