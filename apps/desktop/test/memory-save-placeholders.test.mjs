import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import service from '../resources/plugins/pi.official-enhancements/memory/service.js';

test('memory save handles empty provider placeholders without weakening validation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'memory-placeholders-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const memory = service.createMemoryService({
    plugin: { getDataPath: () => dir },
    session: { getActive: () => ({ sessionId: 'session', projectPath: dir }) },
    workspace: { get: () => ({ path: dir }) },
  });
  await memory.updateSettings({ enabled: true, aiWriteEnabled: true, projectEnabled: true });
  const save = { action: 'save', content: 'Use main.', expectedRevision: 1, id: '', limit: 1, query: '', scope: 'project', title: 'Release branch' };
  const run = (args) => memory.execute(args, { sessionId: 'session', mode: 'agent' });
  const { memory: first } = await run(save);
  assert.equal((await run(save)).memory.id, first.id);
  await assert.rejects(run({ ...save, query: 'search' }), /query.*recall/i);
  await assert.rejects(run({ ...save, id: first.id, expectedRevision: 2 }), { code: 'MEMORY_CONFLICT' });
  await memory.updateSettings({ aiWriteEnabled: false });
  await assert.rejects(run(save), { code: 'MEMORY_DISABLED' });
});
