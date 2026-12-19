import { EMPLOYEE_STARTER_PRESETS, STARTER_EMPLOYEE_TEAMS, starterPortrait, type StarterEmployeeTeam } from "@pi-desktop/shared";
import { Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmployeeAvatar } from "../../../components/employees/EmployeeAvatar";
import { Button, Panel } from "../../../components/ui";
import { useEmployeesStore } from "../../../stores/employees-store";

export function StarterTeamGrid({ disabled, onStart }: {
  disabled: boolean;
  onStart: (team: StarterEmployeeTeam) => void;
}) {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith("en");
  const employees = useEmployeesStore((s) => s.employees);
  const employeesById = new Map(employees.map((employee) => [employee.id, employee]));

  return (
    <section className="starter-teams-grid" aria-label={t("employees.starterTeams.title")}>
      {STARTER_EMPLOYEE_TEAMS.map((preset) => {
        const team = english ? { ...preset, name: preset.nameEn, description: preset.descriptionEn } : preset;
        const members = team.memberPresetIds
          .map((id) => EMPLOYEE_STARTER_PRESETS.find((p) => p.id === id))
          .filter((p) => p !== undefined)
          .map((p) => {
            const installed = employeesById.get(p.id);
            return {
              id: p.id,
              displayName: installed?.displayName ?? (english ? p.displayNameEn : p.displayName),
              role: installed?.role || (english ? p.roleEn : p.role),
              avatarTone: installed?.avatarTone ?? p.avatarTone,
              avatarGlyph: installed?.avatarGlyph ?? p.avatarGlyph,
              avatarImage: installed?.avatarImage ?? starterPortrait(p.id),
            };
          });
        return (
          <Panel key={team.id} className="starter-team-card">
            <header className="starter-team-top">
              <h3 className="starter-team-name">{team.name}</h3>
              <span className="starter-team-mode">{t(`groupChat.modes.${team.mode}`)}</span>
            </header>
            <p className="starter-team-desc">{team.description}</p>
            <ul className="starter-team-members" aria-label={team.name}>
              {members.map(member => (
                <li className="starter-team-member" key={member.id} data-employee-id={member.id}>
                  <EmployeeAvatar tone={member.avatarTone} glyph={member.avatarGlyph} image={member.avatarImage}
                    employeeId={member.id} size="md" />
                  <span className="starter-team-member-name" title={member.displayName}>{member.displayName}</span>
                  <span className="starter-team-member-role" title={member.role}>{member.role}</span>
                </li>
              ))}
            </ul>
            <footer className="starter-team-footer">
              <span className="starter-team-meta">
                {t("groupChat.header.memberCount", { count: members.length })}
                {" · "}{t("employees.starterTeams.lead", { name: members.find(m => m.id === team.leaderPresetId)?.displayName })}
              </span>
              <Button type="button" size="sm" disabled={disabled} onClick={() => onStart(team)}
                aria-label={`${t("employees.starterTeams.startGroup")} · ${team.name}`}>
                <Users size={13} /><span>{t("employees.starterTeams.startGroup")}</span>
              </Button>
            </footer>
          </Panel>
        );
      })}
    </section>
  );
}
