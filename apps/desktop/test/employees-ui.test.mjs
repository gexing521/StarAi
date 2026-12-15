import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("SidebarPrimaryNav exposes AI Employees destination gated by sidebarModules", () => {
  const src = read("../src/components/SidebarNavigation.tsx");
  assert.ok(src.includes('sidebarModuleVisible(modules, "employees")'));
  assert.ok(src.includes('data-nav="employees"'));
  assert.ok(src.includes('setPage("employees")'));
});

test("Sidebar renders SessionIdentityBadge for employee and group session rows", () => {
  const sidebarSrc = read("../src/components/Sidebar.tsx");
  const avatarSrc = read("../src/components/employees/EmployeeAvatar.tsx");
  assert.ok(sidebarSrc.includes("<SessionIdentityBadge session={session} />"));
  assert.ok(avatarSrc.includes('session.sessionKind === "group"'));
  assert.ok(avatarSrc.includes('session.sessionKind === "employee"'));
  assert.ok(avatarSrc.includes("EmployeeAvatarCluster"));
});

test("AppShell mounts lazy EmployeesPage route and hides WorkPanel on employees page", () => {
  const shellSrc = read("../src/features/app/AppShell.tsx");
  const runtimeSrc = read("../src/features/app/useAppShellRuntime.tsx");
  assert.ok(shellSrc.includes('page === "employees"'));
  assert.ok(shellSrc.includes("<EmployeesPage />"));
  assert.ok(runtimeSrc.includes('page === "employees"'));
});

test("EmployeesPage provides starter teams, search/category filter, quick group dock, and import/export", () => {
  const pageSrc = read("../src/pages/EmployeesPage.tsx");
  const editorSrc = read("../src/components/employees/EmployeeEditorDrawer.tsx");
  const importSrc = read("../src/components/employees/EmployeeImportDialog.tsx");
  assert.ok(pageSrc.includes("STARTER_EMPLOYEE_TEAMS"));
  assert.ok(pageSrc.includes('data-testid="quick-group-bar"'));
  assert.ok(pageSrc.includes("EmployeeEditorDrawer"));
  assert.ok(pageSrc.includes("EmployeeImportDialog"));
  // 3-tab minimalist editor contract
  assert.ok(editorSrc.includes('tab === "identity"'));
  assert.ok(editorSrc.includes('tab === "knowledge"'));
  assert.ok(editorSrc.includes('tab === "model"'));
  // Import permission downgrade guard UI
  assert.ok(importSrc.includes("elevatedPermissionIds"));
  assert.ok(importSrc.includes("approvedElevatedIds"));
});
