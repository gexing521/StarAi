// Only the trusted preload may register paths obtained from native File objects.
// Keep this channel outside IPC_WHITELIST and the renderer's generic invoke API.
export const REGISTER_DROPPED_FILES = "pi-desktop/preload/registerDroppedFiles";
