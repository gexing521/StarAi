import { useEffect, useState } from "react";
import { MAX_EMPLOYEE_MCP_SERVERS, MAX_EMPLOYEE_SKILLS } from "@pi-desktop/shared";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api";
import { Checkbox } from "../ui";

type SkillOption = { id: string; name: string; description?: string };
type McpOption = { id: string; name: string; enabled: boolean };

export function EmployeeCapabilitiesSection({
  skills,
  mcpServers,
  onChangeSkills,
  onChangeMcpServers,
}: {
  skills: string[];
  mcpServers: string[];
  onChangeSkills: (next: string[]) => void;
  onChangeMcpServers: (next: string[]) => void;
}) {
  const { t } = useTranslation();
  const [skillOptions, setSkillOptions] = useState<SkillOption[]>([]);
  const [mcpOptions, setMcpOptions] = useState<McpOption[]>([]);

  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([
      api.listUserSkills(),
      api.listBuiltinSkills(),
      api.listMcpServers(),
    ]).then(([userRes, builtinRes, mcpRes]) => {
      if (cancelled) return;
      const mergedSkills: SkillOption[] = [];
      const seenSkills = new Set<string>();
      if (userRes.status === "fulfilled") {
        for (const s of userRes.value?.skills ?? []) {
          if (!s.enabled || seenSkills.has(s.id)) continue;
          seenSkills.add(s.id);
          mergedSkills.push({ id: s.id, name: s.name || s.id, description: s.description });
        }
      }
      if (builtinRes.status === "fulfilled") {
        for (const s of builtinRes.value?.builtins ?? []) {
          if (!s.enabled || seenSkills.has(s.id)) continue;
          seenSkills.add(s.id);
          mergedSkills.push({ id: s.id, name: s.name || s.id, description: s.description });
        }
      }
      for (const boundId of skills) {
        if (!seenSkills.has(boundId)) {
          seenSkills.add(boundId);
          mergedSkills.push({ id: boundId, name: boundId });
        }
      }
      setSkillOptions(mergedSkills);

      const mergedMcp: McpOption[] = [];
      const seenMcp = new Set<string>();
      if (mcpRes.status === "fulfilled") {
        for (const server of mcpRes.value?.servers ?? []) {
          if (seenMcp.has(server.id)) continue;
          seenMcp.add(server.id);
          mergedMcp.push({ id: server.id, name: server.id, enabled: server.enabled });
        }
      }
      for (const boundId of mcpServers) {
        if (boundId === "*" || boundId === "inherit" || seenMcp.has(boundId)) continue;
        seenMcp.add(boundId);
        mergedMcp.push({ id: boundId, name: boundId, enabled: true });
      }
      setMcpOptions(mergedMcp);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleSkill = (id: string) => {
    if (skills.includes(id)) {
      onChangeSkills(skills.filter((item) => item !== id));
    } else if (skills.length < MAX_EMPLOYEE_SKILLS) {
      onChangeSkills([...skills, id]);
    }
  };

  const toggleMcp = (id: string) => {
    if (mcpServers.includes(id)) {
      onChangeMcpServers(mcpServers.filter((item) => item !== id));
    } else if (mcpServers.length < MAX_EMPLOYEE_MCP_SERVERS) {
      onChangeMcpServers([...mcpServers, id]);
    }
  };

  return (
    <>
      <div className="emp-field">
        <span className="emp-label">{t("employees.editor.skillsTitle")}</span>
        <span className="emp-hint">{t("employees.editor.skillsHint")}</span>
        {skillOptions.length === 0 ? (
          <div className="emp-knowledge-empty">{t("employees.editor.noSkills")}</div>
        ) : (
          <div className="emp-knowledge-list">
            {skillOptions.map((skill) => (
              <div key={skill.id} className="emp-knowledge-item">
                <Checkbox
                  checked={skills.includes(skill.id)}
                  onChange={() => toggleSkill(skill.id)}
                  label={
                    <span className="emp-knowledge-meta">
                      <span className="emp-knowledge-label">{skill.name}</span>
                      {skill.description ? (
                        <span className="emp-knowledge-path" title={skill.description}>
                          {skill.description}
                        </span>
                      ) : null}
                    </span>
                  }
                />
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="emp-field">
        <span className="emp-label">{t("employees.editor.mcpTitle")}</span>
        <span className="emp-hint">{t("employees.editor.mcpHint")}</span>
        {mcpOptions.length === 0 ? (
          <div className="emp-knowledge-empty">{t("employees.editor.noMcp")}</div>
        ) : (
          <div className="emp-knowledge-list">
            {mcpOptions.map((server) => (
              <div key={server.id} className="emp-knowledge-item">
                <Checkbox
                  checked={mcpServers.includes(server.id)}
                  onChange={() => toggleMcp(server.id)}
                  label={
                    <span className="emp-knowledge-meta">
                      <span className="emp-knowledge-label">{server.name}</span>
                      <span className="emp-knowledge-path">{server.id}</span>
                    </span>
                  }
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
