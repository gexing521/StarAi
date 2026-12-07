import assert from "node:assert/strict";
import test from "node:test";
import { compareFixedSessions, prependMissing, reconcileSidebarOrder, reorderSessionRows, reorderProjectRows } from "../src/lib/sidebar-fixed-order.ts";
import { compareProjectGroups } from "../src/lib/project-order.ts";
import { loadSidebarPreferences } from "../src/lib/sidebar-preferences.ts";
const row = (id, createdAt, projectPath = "/p") => ({ id, title: id, createdAt, updatedAt: createdAt, projectPath });
const rows = [row("old", "2026-01-01"), row("new", "2026-01-02")];
const ids = (rows, meta) => [...rows].sort((a,b) => compareFixedSessions(a,b,meta)).map(r => r.id);

test("new sessions lead once; replies, titles and incoming order cannot move them", () => {
  const state = { sessions: rows, openProjectPaths: ["/p"], sessionMeta: {}, projectMeta: {} };
  const fixed = reconcileSidebarOrder(state);
  assert.deepEqual(ids(rows, fixed.sessionMeta), ["new", "old"]);
  const changed = rows.map(r => ({...r, title: "renamed", updatedAt: r.id === "old" ? "2030-01-01" : r.updatedAt})).reverse();
  const next = reconcileSidebarOrder({...state, ...fixed, sessions: changed});
  assert.equal(next.sessionMeta, fixed.sessionMeta);
  assert.equal(next.projectMeta, fixed.projectMeta);
  assert.deepEqual(ids(changed, next.sessionMeta), ["new", "old"]);
  const added = [...changed, row("newest", "2026-01-03")];
  const third = reconcileSidebarOrder({...state,...fixed,sessions:added});
  assert.deepEqual(ids(added, third.sessionMeta), ["newest", "new", "old"]);
});

test("project activation/replies never promote existing projects; a new project leads", () => {
  const meta = prependMissing(["/p", "/q"], {});
  assert.equal(prependMissing(["/q", "/p"], meta), meta);
  const next = prependMissing(["/q", "/new", "/p"], meta);
  const projects = ["/p", "/q", "/new"].map(key => ({key,name:key,manualOrder:next[key].order,sessions:[row(key,"2030-01-01")]}));
  assert.deepEqual(projects.sort((a,b) => compareProjectGroups(a,b,"manual")).map(p => p.key),["/new","/p","/q"]);
});

test("drag before/after persists across preference roundtrip and later insertions", () => {
  const state = { sessions: rows, openProjectPaths: ["/p"], sessionMeta: {}, projectMeta: {} };
  const fixed = reconcileSidebarOrder(state);
  const moved = reorderSessionRows(rows, fixed.sessionMeta,"old","new",false);
  assert.deepEqual(ids(rows,moved),["old","new"]);
  const restored = loadSidebarPreferences(JSON.parse(JSON.stringify({...state,...fixed,sessionMeta:moved,projectSort:"manual",sessionView:{sort:"manual",archived:false}})));
  assert.deepEqual(ids(rows,restored.sessionMeta),["old","new"]);
  const added=[...rows,row("newest","2026-01-03")];
  const next=reconcileSidebarOrder({...restored,sessions:added});
  assert.deepEqual(ids(added,next.sessionMeta),["newest","old","new"]);
  assert.deepEqual(ids(rows,reorderSessionRows(rows,moved,"old","new",true)),["new","old"]);
});

test("row reorder rejects cross-project, cross-host, pinned and invalid drops", () => {
  const data=[...rows,row("other","2026-01-03","/other"),{...row("remote","2026-01-04"),remoteHostKey:"host",remoteProjectId:"id"}];
  const meta=prependMissing(data.map(r=>r.id),{new:{pinned:true}});
  for(const target of ["new","other","remote","missing","old"]) assert.equal(reorderSessionRows(data,meta,"old",target,false),meta);
});

test("legacy automatic modes migrate to fixed order without losing metadata", () => {
  const prefs=loadSidebarPreferences({projectSort:"recent",sessionView:{sort:"name",archived:true},sessionMeta:{old:{order:3,manualTitle:true}},projectMeta:{"/p":{order:0,collapsed:true}},openProjectPaths:["/p"]});
  assert.equal(prefs.projectSort,"manual");assert.equal(prefs.sessionView.sort,"manual");
  assert.equal(prefs.sessionMeta.old.order,3);assert.equal(prefs.projectMeta["/p"].collapsed,true);
});

test("project dragging preserves hidden metadata and saved positions on reopen", () => {
  const previous = {"/p":{order:0}, "/q":{order:1}, "/hidden":{collapsed:true,order:5}};
  const next = reorderProjectRows(["/q/", "/p", "/q"], previous);
  assert.equal(next["/q"].order,0); assert.equal(next["/p"].order,1);
  assert.equal(next["/hidden"],previous["/hidden"]);
  assert.equal(prependMissing(["/p","/q"],next),next);
});
