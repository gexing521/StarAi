import { EventEmitter } from "node:events";

export class StubAutoUpdater extends EventEmitter {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  allowPrerelease = false;
  logger = null;
}

export class BaseUpdater extends StubAutoUpdater {
  app = { getAppPath: () => process.cwd(), quit: () => {}, onQuit: () => {} };
  autoRunAppAfterInstall = true;
}

export class NsisUpdater extends BaseUpdater {}

export const autoUpdater = new StubAutoUpdater();

export default { BaseUpdater, NsisUpdater, autoUpdater };
