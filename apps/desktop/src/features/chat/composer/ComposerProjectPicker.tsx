import { useTranslation } from "react-i18next";
import { ConversationProjectMenu } from "../../../components/ConversationProjectMenu";
import { HomeProjectSwitcher } from "../../../components/HomeProjectSwitcher";
import { isRemoteSession } from "../../../lib/remote-session-safety";
import { useAppStore } from "../../../stores/app-store";

export function ComposerProjectPicker() {
  const { t } = useTranslation();
  const id = useAppStore((state) => state.activeSessionId);
  const session = useAppStore((state) => state.sessions.find((entry) => entry.id === id));
  const workspace = useAppStore((state) => state.workspace);
  if (id) return session && !isRemoteSession(session)
    ? <ConversationProjectMenu key={id} session={session} toolbar />
    : null;
  return <HomeProjectSwitcher temporary={!workspace?.path} path={workspace?.path} name={workspace?.name || t("project.noProject")} />;
}
