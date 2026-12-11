import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import service from '../resources/plugins/pi.official-enhancements/memory/service.js';
import model from '../resources/plugins/pi.official-enhancements/memory/model.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'memory-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const host = { sessionId: 'session', projectPath: '/project-a' };
  const api = {
    plugin: { getDataPath: () => dir },
    session: { getActive: () => ({ ...host }) },
    workspace: { get: () => ({ path: host.projectPath }) },
  };
  const memory = service.createMemoryService(api);
  const run = (args, ctx = {}) => memory.execute(args, { sessionId: 'session', mode: 'agent', ...ctx });
  await memory.updateSettings({ aiWriteEnabled: true });
  return { api, host, memory, run, path: join(dir, 'memory.v1.json') };
}

const version = ({ id, revision }) => ({ id, expectedRevision: revision });
const rejects = (promise, code) => assert.rejects(promise, { code: `MEMORY_${code}` });
const date = '2024-02-29';

test('daily journal uses a real local calendar day, appends serially and survives reload', async t => {
  const { run, api } = await fixture(t);
  const today = await run({ action: 'daily_read' });
  assert.equal(today.content, '');
  assert.match(today.date, /^\d{4}-\d\d-\d\d$/);
  for (const invalid of ['../2024-01-01', '2023-02-29', '2024-04-31', '2024-01-01\n', null, 123]) {
    await rejects(run({ action: 'daily_append', date: invalid, content: 'bad' }), 'INVALID_INPUT');
  }
  const results = await Promise.all(['first', 'second'].map(content => run({ action: 'daily_append', date, content })));
  assert.equal(results[1].revision, 2);
  const reloaded = service.createMemoryService(api);
  const day = await reloaded.execute({ action: 'daily_read', date, scope: 'project' }, { sessionId: 'session', mode: 'plan' });
  assert.equal(day.content, 'first\n\nsecond');
  assert.equal(day.journalKey, `daily/${date}`);
  assert.equal(day.id, results[0].id);
  assert.equal((await run({ action: 'daily_read', date: '2024-03-01' })).id, null);
});

test('display title and identical content never alias an ordinary memory and a journal', async t => {
  const { run, memory } = await fixture(t);
  const ordinary = (title, content) => run({ action: 'save', scope: 'project', title, content });
  const day = await run({ action: 'daily_append', date, content: 'same' });
  const { context, entries: [entry] } = await memory.state();
  const first = (await ordinary(entry.title, 'same')).memory;
  assert.notEqual(first.id, day.id);
  assert.equal(first.journalKey, undefined);
  await ordinary(entry.title, 'replacement');
  assert.equal((await run({ action: 'daily_read', date })).content, 'same');
  await memory.save({ context, scope: 'project', ...version(day), title: 'Renamed', content: 'replacement' });
  assert.equal((await run({ action: 'daily_read', date })).content, 'replacement');
  const ordinaryPad = (await ordinary('Scratchpad', '# Scratchpad\n\n- [ ] task')).memory;
  const pad = await run({ action: 'scratchpad_add', content: 'task' });
  assert.notEqual(pad.id, ordinaryPad.id);
  await rejects(run({ action: 'save', scope: 'project', ...version(pad), content: 'overwrite' }), 'INVALID_INPUT');
  await rejects(run({ action: 'delete', scope: 'project', ...version(pad) }), 'INVALID_INPUT');
  await rejects(run({ action: 'save', scope: 'project', journalKey: 'scratchpad', content: 'forged' }), 'INVALID_INPUT');
});

test('scratchpad operations preserve panel notes; guard the numbered view and the pad generation', async t => {
  const { run, memory } = await fixture(t);
  const add = content => run({ action: 'scratchpad_add', content });
  const list = () => run({ action: 'scratchpad_list' });
  const mutate = (action, snapshot, item) => run({ action: `scratchpad_${action}`, ...version(snapshot), ...(item === undefined ? {} : { item }) });
  const original = await add('first');
  await rejects(add('second\n- [ ] injected'), 'INVALID_INPUT');
  await rejects(mutate('done', original, 0), 'INVALID_INPUT');
  await rejects(mutate('done', original, 1.5), 'INVALID_INPUT');
  await rejects(mutate('done', original, 2), 'NOT_FOUND');
  await rejects(run({ action: 'scratchpad_clear_done' }), 'CONFLICT');
  const { context } = await memory.state();
  const notes = 'Notes\r\n<!-- keep this comment -->\r\n- [X] old\r\n- [ ] current\r\n\r\nfooter';
  await memory.save({ context, ...version(original), scope: 'project', title: 'Work list', content: notes });
  await rejects(mutate('done', original, 1), 'CONFLICT');
  const checked = await mutate('done', await list(), 2);
  assert.deepEqual(checked.items.map(i => i.done), [true, true]);
  const undone = await mutate('undo', checked, 2);
  await rejects(mutate('clear_done', checked), 'CONFLICT');
  const cleared = await mutate('clear_done', undone);
  assert.deepEqual(cleared.items, [{ item: 1, text: 'current', done: false }]);
  assert.equal((await memory.state()).entries[0].content, notes.replace('- [X] old\r\n', ''));
  await memory.remove({ context, ...version(cleared), scope: 'project' });
  assert.deepEqual((await list()).items, []);
  const fresh = await add('different');
  assert.equal(fresh.revision, original.revision);
  assert.notEqual(fresh.id, original.id);
  await rejects(mutate('done', original, 1), 'CONFLICT');
  assert.equal((await list()).items[0].done, false);
});

test('journals require project scope and read access; only Agent with write access can mutate', async t => {
  const { run, host, memory } = await fixture(t);
  const read = { action: 'daily_read', date };
  const write = { action: 'daily_append', date, content: 'private' };
  const pad = await run({ action: 'scratchpad_add', content: 'one' });
  const mutations = [write, { action: 'scratchpad_add', content: 'two' }, ...['done', 'undo'].map(op => ({ action: `scratchpad_${op}`, ...version(pad), item: 1 })), { action: 'scratchpad_clear_done', ...version(pad) }];
  for (const mode of ['plan', 'goal']) {
    for (const action of mutations) await rejects(run(action, { mode }), 'DISABLED');
    assert.equal((await run(read, { mode })).content, '');
    assert.equal((await run({ action: 'scratchpad_list' }, { mode })).revision, 1);
  }
  for (const scope of ['user', 'all', null]) await rejects(run({ ...write, scope }), 'INVALID_INPUT');
  for (const [patch, code] of [[{ aiReadEnabled: false }, 'DISABLED'], [{ projectEnabled: false }, 'SCOPE_DISABLED'], [{ enabled: false }, 'DISABLED']]) {
    await memory.updateSettings(patch);
    for (const args of [...mutations, read, { action: 'scratchpad_list' }]) await rejects(run(args), code);
    await memory.updateSettings({ [Object.keys(patch)[0]]: true });
  }
  await memory.updateSettings({ aiWriteEnabled: false });
  for (const args of mutations) await rejects(run(args), 'DISABLED');
  assert.equal((await run(read)).id, null);
  host.projectPath = null;
  await rejects(run(read), 'NO_PROJECT');
});

test('journal reads and publishes revalidate project and invoking session', async t => {
  const { api, host, run, path } = await fixture(t);
  await run({ action: 'daily_append', date, content: 'project A' });
  const before = await readFile(path, 'utf8');
  const initial = { ...host };
  for (const [action, switchOn, patch, code] of [
    [{ action: 'daily_read', date }, 3, { projectPath: '/project-b' }, 'CONTEXT_CHANGED'],
    [{ action: 'daily_append', date, content: 'wrong' }, 5, { sessionId: 'session-b' }, 'SESSION_CHANGED'],
    [{ action: 'scratchpad_add', content: 'wrong' }, 5, { projectPath: '/project-b' }, 'CONTEXT_CHANGED'],
  ]) {
    Object.assign(host, initial);
    let calls = 0;
    api.session.getActive = () => {
      if (++calls === switchOn) Object.assign(host, patch);
      return { ...host };
    };
    await rejects(run(action), code);
    assert.equal(await readFile(path, 'utf8'), before);
  }
  assert.equal((await run({ action: 'daily_read', date })).id, null);
  Object.assign(host, initial);
  assert.equal((await run({ action: 'daily_read', date })).content, 'project A');
});

test('capacity failures do not truncate prior entries or bypass ordinary project quotas', async t => {
  const { run, memory } = await fixture(t);
  const limits = model.limitsFor('project');
  const full = 'd'.repeat(limits.contentChars);
  const write = content => run({ action: 'daily_append', date, content });
  await write(full);
  await rejects(write('one more'), 'CAPACITY');
  assert.equal((await run({ action: 'daily_read', date })).content, full);
  const fill = (i, length) => run({ action: 'save', scope: 'project', title: `fill ${i}`, content: `${i}`.padEnd(length, 'a') });
  let remaining = limits.totalChars - full.length;
  for (let i = 0; remaining > 0; i++) {
    const size = Math.min(limits.contentChars, remaining);
    await fill(i, size);
    remaining -= size;
  }
  await rejects(run({ action: 'scratchpad_add', content: 'would exceed total' }), 'CAPACITY');
  await rejects(fill('overflow', 10), 'CAPACITY');
  assert.equal((await memory.state()).entries.reduce((n, e) => n + e.content.length, 0), limits.totalChars);
});

test('persisted journal identity is validated without rewriting corrupt data', async t => {
  const { api, run, path } = await fixture(t);
  await run({ action: 'scratchpad_add', content: 'persist me' });
  const raw = JSON.parse(await readFile(path, 'utf8'));
  for (const entries of [
    [{ ...raw.entries[0], journalKey: 'daily/2025-02-29' }],
    [{ ...raw.entries[0], journalKey: '../scratchpad' }],
    [{ ...raw.entries[0], owner: 'local-user', scope: 'user' }],
    [...raw.entries, { ...raw.entries[0], id: 'duplicate' }],
  ]) {
    const corrupt = JSON.stringify({ ...raw, entries });
    await writeFile(path, corrupt);
    await rejects(service.createMemoryService(api).state(), 'STORAGE_INVALID');
    assert.equal(await readFile(path, 'utf8'), corrupt);
  }
});

test('write-only saves return no old data, and only the panel may delete a user preference', async t => {
  const { memory, run } = await fixture(t);
  const { context } = await memory.state();
  const { entries: [pref] } = await memory.save({ context, scope: 'user', content: 'preference' });
  await rejects(run({ action: 'delete', scope: 'user', ...version(pref) }), 'DISABLED');
  const save = { action: 'save', scope: 'project', content: 'first' };
  const project = (await run({ ...save, title: 'private' })).memory;
  await memory.updateSettings({ aiReadEnabled: false });
  assert.deepEqual(await run(save), { ok: true });
  assert.deepEqual(await run({ ...save, ...version(project), content: 'second' }), { ok: true });
  assert.deepEqual(await run({ ...save, scope: 'user', content: 'preference' }), { ok: true });
  const after = await memory.remove({ context, scope: 'user', ...version(pref) });
  assert.equal(after.entries.length, 1);
  assert.equal(after.entries[0].content, 'second');
});

test('active journal entries share project slots; panel deletion frees a slot', async t => {
  const { api, path } = await fixture(t);
  const raw = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(raw.schemaVersion, 3);
  const stamp = '2024-02-01T00:00:00Z';
  raw.entries = Array.from({ length: model.limitsFor('project').entries }, (_, i) => ({
    id: `seed-${i}`, scope: 'project', owner: 'path:/project-a', title: '', content: `seed ${i}`,
    source: 'manual', revision: 1, createdAt: stamp, updatedAt: stamp,
  }));
  await writeFile(path, JSON.stringify(raw));
  const memory = service.createMemoryService(api);
  const write = () => memory.execute({ action: 'scratchpad_add', content: 'task' }, { sessionId: 'session', mode: 'agent' });
  await rejects(write(), 'CAPACITY');
  const { context, entries: [first] } = await memory.state();
  await memory.remove({ context, scope: 'project', ...version(first) });
  assert.equal((await write()).items[0].text, 'task');
});

test('confirming a replacement at the user limit retires only the old preference', async t => {
  const { api, path } = await fixture(t);
  const raw = JSON.parse(await readFile(path, 'utf8'));
  const stamp = '2024-02-01T00:00:00Z';
  raw.entries = Array.from({ length: model.limitsFor('user').entries }, (_, i) => ({
    id: `user-${i}`, scope: 'user', owner: 'local-user', title: `key ${i}`, content: `old ${i}`,
    source: 'manual', revision: 1, createdAt: stamp, updatedAt: stamp,
  }));
  await writeFile(path, JSON.stringify(raw));
  const memory = service.createMemoryService(api);
  const offer = await memory.execute({ action: 'save', scope: 'user', title: 'key 0', content: 'replacement' }, { sessionId: 'session', mode: 'agent' });
  assert.equal((await memory.state()).entries[0].content, 'old 0');
  const accepted = await memory.acceptProposal({ id: offer.proposal.id });
  assert.equal(accepted.proposals.length, 0);
  assert.equal(accepted.entries.length, raw.entries.length);
  assert.ok(accepted.entries.every(e => e.id !== 'user-0'));
  assert.ok((await service.createMemoryService(api).state()).entries.some(e => e.content === 'replacement'));
});
