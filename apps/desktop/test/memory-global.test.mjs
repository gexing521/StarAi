import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import service from '../resources/plugins/pi.official-enhancements/memory/service.js';

register(new URL('./helpers/ts-import-hooks.mjs', import.meta.url));

test('global memory skill is local, discoverable and respects the disabled list', async () => {
  const { builtinSkills, loadBuiltinSkillBody } = await import('../electron/main/builtin-skills.ts');
  const id = 'pi-desktop/memory';
  const visible = options => builtinSkills(options).some(skill => skill.id === id);
  assert.equal(visible({}), true);
  assert.equal(visible({ disabledIds: [id] }), false);
  assert.equal(visible({ remote: true }), false);
  const { body } = loadBuiltinSkillBody(id);
  assert.match(body, /plugin_pi_official_enhancements_propose_user_memory/);
  assert.match(body, /plugin_pi_official_enhancements_recall_user_memory/);
});

test('padded global save writes immediately without confirmation and survives reload and a project switch', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'memory-global-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let projectPath = '/project-a';
  const api = {
    plugin: { getDataPath: () => dir },
    session: { getActive: () => ({ sessionId: 'session', projectPath }) },
    workspace: { get: () => ({ path: projectPath }) },
  };
  const memory = service.createMemoryService(api);
  const ctx = { sessionId: 'session', mode: 'agent' };
  const run = args => memory.execute(args, ctx);
  const padding = { date: '2026-12-12', item: 1, id: '', expectedRevision: 1, limit: 1, title: '' };
  const save = { ...padding, action: 'save', scope: 'user', query: '', content: 'Prefer Sculta for 3D models.' };
  const recall = { ...padding, action: 'recall', scope: 'user', query: 'Sculta', content: 'Sculta' };
  const first = await run(save);
  assert.equal(first.ok, true);
  assert.equal(first.proposed, undefined);
  assert.equal(first.memory.content, save.content);
  assert.equal((await memory.state()).proposals.length, 0);
  assert.deepEqual((await run(recall)).memories.map(m => m.content), [save.content]);
  projectPath = '/project-b';
  const reloaded = service.createMemoryService(api);
  assert.deepEqual((await reloaded.execute(recall, ctx)).memories.map(m => m.content), [save.content]);
  assert.equal((await run(save)).duplicate, true);
  await assert.rejects(run({ ...save, owner: 'other' }), { code: 'MEMORY_INVALID_INPUT' });
  await assert.rejects(run({ ...save, scope: 'all' }), { code: 'MEMORY_INVALID_INPUT' });
  await memory.updateSettings({ userEnabled: false });
  await assert.rejects(run(save), { code: 'MEMORY_SCOPE_DISABLED' });
});
