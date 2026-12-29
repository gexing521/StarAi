import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("chat surfaces do not reopen team creation or the expert directory", () => {
  const src = read("../src/components/SidebarNavigation.tsx");
  assert.doesNotMatch(src, /GroupCreateDialog|data-nav="(?:employees|new-group)"/);
  for (const component of ["GroupChatHeader", "GroupInspectorDrawer"]) {
    assert.doesNotMatch(read(`../src/features/chat/group/${component}.tsx`), /UpgradeToGroupDialog|setPage\("employees"\)/);
  }
});

test("Sidebar renders SessionIdentityBadge for employee and group session rows", () => {
  const sidebarSrc = read("../src/components/Sidebar.tsx");
  const avatarSrc = read("../src/components/employees/EmployeeAvatar.tsx");
  assert.ok(sidebarSrc.includes("<SessionIdentityBadge session={session} />"));
  assert.ok(avatarSrc.includes('session.sessionKind === "group"'));
  assert.ok(avatarSrc.includes('session.sessionKind === "employee"'));
  assert.ok(avatarSrc.includes("EmployeeAvatarCluster"));
});

test("AppShell no longer registers an employee directory route", () => {
  const shellSrc = read("../src/features/app/AppShell.tsx");
  const runtimeSrc = read("../src/features/app/useAppShellRuntime.tsx");
  assert.doesNotMatch(shellSrc, /EmployeesPage|page === "employees"/);
  assert.doesNotMatch(runtimeSrc, /page === "employees"/);
});

test("EmployeesPage keeps templates out of the directory and provides filters, quick grouping and import/export", () => {
  const pageSrc = read("../src/pages/EmployeesPage.tsx");
  const cssSrc = read("../src/styles/employees.css");
  const editorSrc = read("../src/components/employees/EmployeeEditorDrawer.tsx");
  const pickerSrc = read("../src/components/employees/EmployeeModelPicker.tsx");
  const avatarSrc = read("../src/components/employees/EmployeeAvatar.tsx");
  const importSrc = read("../src/components/employees/EmployeeImportDialog.tsx");
  assert.ok(!pageSrc.includes("STARTER_EMPLOYEE_TEAMS"));
  assert.ok(pageSrc.includes("<GroupCreateDialog"));
  assert.ok(pageSrc.includes('data-testid="quick-group-bar"'));
  assert.ok(pageSrc.includes("EmployeeEditorDrawer"));
  assert.ok(pageSrc.includes("EmployeeImportDialog"));
  // Top titlebar clearance & no-drag header actions (prevents macOS/Windows titlebar occlusion)
  assert.ok(pageSrc.includes('className="route-scroll"'));
  assert.ok(pageSrc.includes("employees-header-actions no-drag"));
  assert.ok(cssSrc.includes("var(--ds-toolbar-height"));
  // Dynamic non-empty category pills with counts
  assert.ok(pageSrc.includes("visibleCategories"));
  assert.ok(pageSrc.includes("emp-filter-pill-count"));
  // 3-tab minimalist editor contract with AI Avatar Studio & categorized model picker
  assert.ok(editorSrc.includes('tab === "identity"'));
  assert.ok(editorSrc.includes('tab === "knowledge"'));
  assert.ok(editorSrc.includes('tab === "model"'));
  assert.ok(editorSrc.includes("ModalLayer"));
  assert.ok(editorSrc.includes('data-testid="employee-avatar-studio"'));
  assert.ok(editorSrc.includes('data-testid="generate-avatar-btn"'));
  assert.ok(editorSrc.includes("EmployeeModelPicker"));
  assert.ok(pickerSrc.includes("useComposerModelMenu"));
  assert.ok(pickerSrc.includes("ComposerModelList"));
  assert.ok(avatarSrc.includes("employeeAvatarUrl"));
  // Import permission downgrade guard UI
  assert.ok(importSrc.includes("elevatedPermissionIds"));
  assert.ok(importSrc.includes("approvedElevatedIds"));
});
