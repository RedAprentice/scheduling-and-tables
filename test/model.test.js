import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  ITEM_KEYS, normalize, assignMissingIds, newId, duplicateIds, invalidFields, serialize,
} from '../public/js/model.js';

const F = '2026-01-01T00:00:00.000Z';

test('normalize fills defaults for missing fields only', () => {
  const d = normalize({ schemaVersion: 1, items: [{ id: 'a', table: 'stories', title: 'T' }] }, F);
  assert.deepEqual(d.items[0], { id: 'a', table: 'stories', ref: '', title: 'T', status: 'todo',
    focus: 'none', nextStep: '', links: '', notes: '', created: F, updated: F, archived: false });
});

test('normalize keeps unknown fields and invalid enum values', () => {
  const i = normalize({ items: [{ id: 'a', status: 'wip', color: 'red' }] }, F).items[0];
  assert.equal(i.status, 'wip');
  assert.equal(i.color, 'red');
});

test('missing id stays missing until assignMissingIds', () => {
  const d = normalize({ items: [{ title: 'x' }, { id: 'keep' }] }, F);
  assert.equal(d.items[0].id, undefined);
  const out = assignMissingIds(d);
  assert.match(out.items[0].id, /^[a-z0-9]{6}$/);
  assert.equal(out.items[1].id, 'keep');
});

test('normalize rejects a file without an items list', () => {
  assert.throws(() => normalize({ schemaVersion: 1 }, F), /no "items" list/);
});

test('serialize orders keys and items', () => {
  const out = serialize({
    extra: true,
    items: [
      { title: 'A', id: 'a', color: 'red', created: '2026-12-02T00:00:00.000Z', table: 'stories' },
      { updated: F, id: 'b', color: 'blue', created: '2026-12-01T00:00:00.000Z', archived: false },
    ],
    schemaVersion: 1,
  });
  const parsed = JSON.parse(out);
  assert.deepEqual(Object.keys(parsed).slice(0, 2), ['schemaVersion', 'items']);
  assert.equal(Object.keys(parsed)[2], 'extra');
  assert.deepEqual(parsed.items.map(i => i.id), ['b', 'a']);
  const full = serialize(normalize({ items: [{ id: 'x', color: 'red', title: 'T' }] }, F));
  assert.deepEqual(Object.keys(JSON.parse(full).items[0]), [...ITEM_KEYS, 'color']);
  assert.ok(out.endsWith('}\n'));
  assert.match(out, /\n  "items": \[/);
});

test('serialize round-trips non-ASCII', () => {
  const once = serialize(normalize({ items: [{ id: 'a', title: 'Café — 🚀' }] }, F));
  assert.equal(serialize(JSON.parse(once)), once);
  assert.ok(once.includes('Café — 🚀'));
});

test('serialize keeps non-object entries after object items', () => {
  const out = JSON.parse(serialize({ items: ['x', { id: 'a', created: F }, 7] }));
  assert.deepEqual(out.items.map(i => (typeof i === 'object' ? i.id : i)), ['a', 'x', 7]);
});

test('duplicateIds names each duplicate once', () => {
  assert.deepEqual(duplicateIds([{ id: 'a' }, { id: 'b' }, { id: 'a' }, { id: 'a' }]), ['a']);
});

test('newId is short, unique and avoids existing ids', () => {
  const seen = new Set(['aaaaaa']);
  for (let n = 0; n < 1000; n++) {
    const id = newId(seen);
    assert.match(id, /^[a-z0-9]{6}$/);
    assert.ok(!seen.has(id));
    seen.add(id);
  }
});

test('invalidFields lists bad enum values', () => {
  assert.deepEqual(invalidFields({ table: 'stories', status: 'wip', focus: 'active' }), ['status']);
});

test('example file is valid and canonical', async () => {
  const text = await readFile(new URL('../data/tasks.example.json', import.meta.url), 'utf8');
  const d = normalize(JSON.parse(text), F);
  assert.equal(d.items.length, 4);
  assert.deepEqual(duplicateIds(d.items), []);
  assert.ok(d.items.every(i => invalidFields(i).length === 0));
  assert.equal(serialize(d), text);
});
