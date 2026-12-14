import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, applyOps, validateOps } from '../public/js/model.js';

const NOW = '2026-12-11T18:00:00.000Z';
const OLD = '2026-12-01T00:00:00.000Z';
const base = () => normalize({ schemaVersion: 1, items: [
  { id: 'a', table: 'stories', title: 'A', updated: OLD, color: 'red' },
  { id: 'b', table: 'projects', title: 'B' }] }, OLD);
const opts = { now: NOW, makeId: () => 'newid1' };

test('set changes the field and stamps updated', () => {
  const { data } = applyOps(base(), [{ op: 'set', id: 'a', field: 'status', value: 'blocked' }], opts);
  assert.equal(data.items[0].status, 'blocked');
  assert.equal(data.items[0].updated, NOW);
});

test('set with the same value leaves updated alone', () => {
  const { data } = applyOps(base(), [{ op: 'set', id: 'a', field: 'title', value: 'A' }], opts);
  assert.equal(data.items[0].title, 'A');
  assert.equal(data.items[0].updated, OLD);
});

test('set keeps unknown fields on the item', () => {
  const { data } = applyOps(base(), [{ op: 'set', id: 'a', field: 'title', value: 'A2' }], opts);
  assert.equal(data.items[0].color, 'red');
});

test('add returns the new id with defaults and timestamps', () => {
  const { data, added } = applyOps(base(), [{ op: 'add', table: 'projects', fields: { title: 'N' } }], opts);
  assert.deepEqual(added, ['newid1']);
  const n = data.items.find(i => i.id === 'newid1');
  assert.equal(n.table, 'projects'); assert.equal(n.focus, 'none'); assert.equal(n.archived, false);
  assert.equal(n.title, 'N'); assert.equal(n.status, 'todo');
  assert.equal(n.created, NOW); assert.equal(n.updated, NOW);
});

test('archive then restore toggles archived and stamps updated', () => {
  const archived = applyOps(base(), [{ op: 'archive', id: 'a' }], opts).data;
  assert.equal(archived.items[0].archived, true);
  assert.equal(archived.items[0].updated, NOW);
  const later = { now: '2026-12-12T00:00:00.000Z', makeId: opts.makeId };
  const restored = applyOps(archived, [{ op: 'restore', id: 'a' }], later).data;
  assert.equal(restored.items[0].archived, false);
  assert.equal(restored.items[0].updated, later.now);
});

test('archive of an already archived item leaves updated alone', () => {
  const once = applyOps(base(), [{ op: 'archive', id: 'a' }], opts).data;
  const twice = applyOps(once, [{ op: 'archive', id: 'a' }], { now: '2027-01-01T00:00:00.000Z', makeId: opts.makeId }).data;
  assert.equal(twice.items[0].updated, NOW);
});

test('applyOps does not mutate its input', () => {
  const d = base();
  const before = structuredClone(d);
  applyOps(d, [
    { op: 'set', id: 'a', field: 'title', value: 'Z' },
    { op: 'add', table: 'stories', fields: {} },
    { op: 'archive', id: 'b' },
  ], opts);
  assert.deepEqual(d, before);
});

test('validateOps accepts a valid batch', () => {
  const ops = [
    { op: 'set', id: 'a', field: 'status', value: 'done' },
    { op: 'add', table: 'stories', fields: { title: 'N' } },
    { op: 'archive', id: 'b' },
  ];
  assert.equal(validateOps(base(), ops), null);
});

test('validateOps rejects bad operations', () => {
  const d = base();
  for (const [ops, msg] of [
    [[], 'ops must be a non-empty array'],
    [[{ op: 'delete', id: 'a' }], 'unknown op "delete"'],
    [[{ op: 'set', id: 'zz', field: 'title', value: 'x' }], 'unknown id "zz"'],
    [[{ op: 'set', id: 'a', field: 'color', value: 'x' }], 'unknown field "color"'],
    [[{ op: 'set', id: 'a', field: 'table', value: 'projects' }], 'unknown field "table"'],
    [[{ op: 'set', id: 'a', field: 'status', value: 'wip' }], 'invalid status "wip"'],
    [[{ op: 'set', id: 'a', field: 'focus', value: 'hot' }], 'invalid focus "hot"'],
    [[{ op: 'add', table: 'misc', fields: {} }], 'invalid table "misc"'],
    [[{ op: 'set', id: 'a', field: 'title', value: 5 }], 'value for "title" must be a string'],
  ]) assert.equal(validateOps(d, ops), msg);
});

test('validateOps rejects operations on duplicate ids', () => {
  const d = normalize({ items: [{ id: 'a', title: 'one' }, { id: 'a', title: 'two' }] }, OLD);
  assert.equal(validateOps(d, [{ op: 'set', id: 'a', field: 'title', value: 'x' }]),
    'duplicate id "a"; fix tasks.json');
  assert.equal(validateOps(d, [{ op: 'archive', id: 'a' }]), 'duplicate id "a"; fix tasks.json');
});

test('operations never target non-object items', () => {
  const d = normalize({ items: [{ id: 'a' }, 'a', 7] }, OLD);
  assert.equal(validateOps(d, [{ op: 'archive', id: 'a' }]), null);
  assert.equal(validateOps(d, [{ op: 'archive', id: 'undefined' }]), 'unknown id "undefined"');
});

test('an op without an id never matches an item without an id', () => {
  const one = normalize({ items: [{ title: 'no id' }, { id: 'a' }] }, OLD);
  const two = normalize({ items: [{ title: 'x' }, { title: 'y' }] }, OLD);
  for (const d of [one, two]) {
    assert.equal(validateOps(d, [{ op: 'archive' }]), 'unknown id "undefined"');
    assert.equal(validateOps(d, [{ op: 'set', field: 'title', value: 'z' }]), 'unknown id "undefined"');
    assert.equal(validateOps(d, [{ op: 'restore', id: null }]), 'unknown id "null"');
  }
});

test('validateOps rejects bad fields on add', () => {
  const d = base();
  for (const [fields, msg] of [
    [{ color: 'x' }, 'unknown field "color"'],
    [{ status: 'wip' }, 'invalid status "wip"'],
    [{ focus: 'hot' }, 'invalid focus "hot"'],
    [{ title: 5 }, 'value for "title" must be a string'],
  ]) assert.equal(validateOps(d, [{ op: 'add', table: 'stories', fields }]), msg);
});
