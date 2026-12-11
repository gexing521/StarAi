import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import store from '../resources/plugins/pi.official-enhancements/memory/store.js';
import model from '../resources/plugins/pi.official-enhancements/memory/model.js';

const now = '2026-02-03T12:00:00.000Z';
const ok = () => {};
const invalid = { code: 'MEMORY_STORAGE_INVALID' };
const document = (entries = []) => ({ schemaVersion: 3, settings: { ...model.DEFAULTS }, entries, proposals: [] });
const entry = (id, changes = {}) => ({ id, scope: 'project', owner: 'path:/synthetic/private-a', title: id,
  content: `# ${id}\n\n- 示例 🍀`, revision: 1, source: 'manual', createdAt: now, updatedAt: now,
  validUntil: null, supersededBy: null, ...changes });

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'memory-markdown-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const index = join(dir, 'memory.v1.json');
  const open = () => store.createStore(() => dir);
  return { dir, index, open, disk: async () => JSON.parse(await readFile(index, 'utf8')) };
}

async function files(dir) {
  const result = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) result.push(...await files(path));
    else result.push(path);
  }
  return result.sort();
}
const markdown = async dir => (await files(dir)).filter(path => path.endsWith('.md'));

test('schema 3 is untouched on open; legacy edits stay inline before and after the first new ID', async t => {
  const { dir, index, open, disk } = await fixture(t);
  const doc = document([entry('legacy')]);
  doc.proposals.push({ id: 'proposal', content: 'User suggestion', title: 'Pending', createdAt: now });
  const original = JSON.stringify(doc);
  await writeFile(index, original);
  const writer = open();
  assert.deepEqual(await writer.read(), doc);
  assert.equal(await readFile(index, 'utf8'), original);
  doc.entries[0].content = 'Edited legacy text';
  await writer.write(doc, ok);
  assert.deepEqual(await disk(), doc);
  assert.deepEqual(await files(dir), [index]);

  doc.entries.push(entry('new-a', { journalKey: 'scratchpad' }), entry('new-b', { owner: 'path:/synthetic/private-b' }),
    entry('new-user', { scope: 'user', owner: 'local-user' }));
  await writer.write(doc, ok);
  const mixed = await disk();
  assert.equal(mixed.schemaVersion, 4);
  assert.throws(() => model.validateDocument(mixed), invalid);
  assert.deepEqual(mixed.entries[0], doc.entries[0]);
  assert.equal(mixed.entries[1].journalKey, 'scratchpad');
  const paths = await markdown(dir);
  assert.equal(paths.length, 3);
  assert.equal(new Set(paths.map(dirname)).size, 3);
  for (const [i, row] of mixed.entries.slice(1).entries()) {
    const path = paths.find(path => path.endsWith(row.bodyRef));
    assert.ok(path);
    assert.equal(Object.hasOwn(row, 'content'), false);
    assert.equal(await readFile(path, 'utf8'), doc.entries[i + 1].content);
    assert.doesNotMatch(relative(dir, path), /synthetic|private-[ab]/);
    if (process.platform !== 'win32') {
      assert.equal((await stat(path)).mode & 0o077, 0);
      assert.equal((await stat(dirname(path))).mode & 0o077, 0);
    }
  }
  const reopened = open();
  assert.deepEqual(await reopened.read(), doc);
  doc.entries[0].content = 'Second legacy edit';
  doc.entries[1].validUntil = now; // retire without rewriting its history body
  await reopened.write(doc, ok);
  assert.deepEqual(await markdown(dir), paths);
  assert.deepEqual((await disk()).entries[0], doc.entries[0]);
  assert.deepEqual(await open().read(), doc);
});

test('cancel after staging: old index and bodies survive, new bodies are not published or reused', async t => {
  const { dir, index, open } = await fixture(t);
  const writer = open();
  const initial = document([entry('a')]);
  await writer.write(initial, ok);
  const original = await readFile(index, 'utf8');
  const [oldBody] = await markdown(dir);
  const next = structuredClone(initial);
  next.entries[0].content = 'Replacement';
  next.entries[0].revision++;
  next.entries.push(entry('b'));
  let calls = 0, staged;
  await assert.rejects(writer.write(next, async () => {
    if (++calls === 2) {
      staged = (await markdown(dir)).filter(path => path !== oldBody);
      assert.equal(staged.length, 2);
      assert.deepEqual(await open().read(), initial);
      throw Object.assign(new Error('synthetic cancellation'), { code: 'MEMORY_CANCELLED' });
    }
  }), { code: 'MEMORY_CANCELLED' });
  assert.equal(await readFile(index, 'utf8'), original);
  assert.deepEqual(await writer.read(), initial);
  assert.deepEqual(await files(dir), [oldBody, index].sort());
  // Simulate unreachable remnants from an interrupted process. They are never used.
  for (const path of staged) await writeFile(path, 'unrelated remnant');
  await writer.write(next, ok);
  assert.deepEqual(await open().read(), next);
  if (process.platform === 'win32') assert.equal(await readFile(oldBody, 'utf8'), initial.entries[0].content);
  else await assert.rejects(stat(oldBody), { code: 'ENOENT' });
  for (const path of staged) assert.equal(await readFile(path, 'utf8'), 'unrelated remnant');
});

for (const kind of ['missing', 'modified', 'oversize', 'malformed ref', 'inline plus ref', 'symlink']) {
  test(`invalid Markdown store fails closed: ${kind}`, { skip: kind === 'symlink' && process.platform === 'win32' }, async t => {
    const { dir, index, open, disk } = await fixture(t);
    const writer = open();
    const doc = document([entry('data')]);
    await writer.write(doc, ok);
    const [body] = await markdown(dir);
    if (kind === 'missing') await rm(body);
    if (kind === 'modified') await writeFile(body, 'other valid text');
    if (kind === 'oversize') await writeFile(body, 'x'.repeat(32768));
    if (kind === 'symlink') {
      const target = join(dir, 'other.md');
      await writeFile(target, doc.entries[0].content);
      await rm(body); await symlink(target, body);
    }
    if (kind === 'malformed ref' || kind === 'inline plus ref') {
      const damaged = await disk();
      if (kind === 'malformed ref') damaged.entries[0].bodyRef = '../outside.md';
      else damaged.entries[0].content = 'ambiguous';
      await writeFile(index, JSON.stringify(damaged));
    }
    const unchanged = await readFile(index, 'utf8');
    await assert.rejects(open().read(), invalid);
    await assert.rejects(open().write(document(), ok), invalid);
    assert.equal(await readFile(index, 'utf8'), unchanged);
  });
}

test('oversized or unsupported index is never replaced on direct write', async t => {
  const { index, open } = await fixture(t);
  for (const text of [' '.repeat(model.LIMITS.fileBytes + 1), '{', '{"schemaVersion":5}']) {
    await writeFile(index, text);
    await assert.rejects(open().write(document(), ok), invalid);
    assert.equal(await readFile(index, 'utf8'), text);
  }
});

test('mixed schema reload uses the model’s per-owner quota, not a global 150-entry cap', async t => {
  const { index, open, disk } = await fixture(t);
  const doc = document(Array.from({ length: 150 }, (_, i) => entry(`legacy-${i}`, { owner: `path:/fixture/${i % 2}` })));
  await writeFile(index, JSON.stringify(doc));
  doc.entries.push(entry('new'));
  await open().write(doc, ok);
  assert.equal((await disk()).schemaVersion, 4);
  assert.deepEqual(await open().read(), doc);
});

for (const kind of ['directory', 'symlink', 'dangling symlink', 'fifo']) {
  test(`index is not a regular file: ${kind}`, { skip: kind !== 'directory' && process.platform === 'win32' }, async t => {
    const { dir, index, open } = await fixture(t);
    if (kind === 'directory') await mkdir(index);
    else if (kind === 'fifo') execFileSync('mkfifo', [index]);
    else {
      const target = join(dir, 'elsewhere');
      if (kind === 'symlink') await writeFile(target, JSON.stringify(document()));
      await symlink(target, index);
    }
    await assert.rejects(open().read(), invalid);
    await assert.rejects(open().write(document(), ok), invalid);
  });
}

test('failed index rename preserves the old generation and rolls back staged bodies', async t => {
  const { dir, open } = await fixture(t);
  const initial = document([entry('original')]);
  const writer = open();
  await writer.write(initial, ok);
  const before = await files(dir);
  const next = structuredClone(initial);
  next.entries[0].content = 'Uncommitted update';
  let guards = 0;
  await assert.rejects(writer.write(next, async () => {
    if (++guards === 2) {
      const temp = (await readdir(dir)).find(name => name.endsWith('.tmp'));
      await rm(join(dir, temp)); // only the index temp disappears, before rename
    }
  }), { code: 'MEMORY_STORAGE_IO' });
  assert.equal(guards, 2);
  assert.deepEqual(await files(dir), before);
  assert.deepEqual(await writer.read(), initial);
  assert.deepEqual(await open().read(), initial);
});
