import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STATUS_ORDER, defaultSort, sortItems, nowItems, activeCount } from '../public/js/sort.js';

const item = (id, over = {}) => ({
  id, table: 'stories', ref: '', title: id, status: 'todo', focus: 'none',
  updated: '2026-12-01T10:00:00.000Z', ...over,
});
const ids = (list) => list.map((i) => i.id);
const statuses = (list) => list.map((i) => i.status);

test('status sorts by logical order, not alphabetically', () => {
  const items = ['todo', 'done', 'blocked', 'waiting', 'in_progress'].map((s) => item(s, { status: s }));
  const asc = sortItems(items, 'stories', { column: 'status', dir: 'asc' });
  const desc = sortItems(items, 'stories', { column: 'status', dir: 'desc' });
  assert.deepEqual(statuses(asc), ['blocked', 'in_progress', 'waiting', 'todo', 'done']);
  assert.deepEqual(statuses(desc), ['done', 'todo', 'waiting', 'in_progress', 'blocked']);
  assert.deepEqual(STATUS_ORDER, ['blocked', 'in_progress', 'waiting', 'todo', 'done']);
});

test('ties break by updated newest first', () => {
  const items = [
    item('old', { updated: '2026-12-01T10:00:00.000Z' }),
    item('new', { updated: '2026-12-05T10:00:00.000Z' }),
  ];
  const out = sortItems(items, 'stories', { column: 'status', dir: 'asc' });
  assert.deepEqual(ids(out), ['new', 'old']);
});

test('now keeps Active before Monitor for every sort', () => {
  const items = [
    item('m1', { focus: 'monitor', title: 'zzz' }),
    item('a1', { focus: 'active', title: 'aaa' }),
    item('a2', { focus: 'active', title: 'mmm' }),
    item('m2', { focus: 'monitor', title: 'bbb' }),
  ];
  const out = sortItems(items, 'now', { column: 'title', dir: 'desc' });
  assert.deepEqual(ids(out), ['a2', 'a1', 'm1', 'm2']);
});

test('nowItems drops done, archived and focus none, leaving focus alone', () => {
  const items = [
    item('a', { focus: 'active', status: 'todo' }),
    item('b', { focus: 'monitor', status: 'waiting' }),
    item('c', { focus: 'active', status: 'done' }),
    item('d', { focus: 'active', archived: true }),
    item('e', { focus: 'none', status: 'todo' }),
  ];
  const out = nowItems(items);
  assert.deepEqual(ids(out), ['a', 'b']);
  assert.equal(items[2].focus, 'active');
  assert.equal(out[0], items[0]);
});

test('activeCount is not capped at the soft limit', () => {
  const items = Array.from({ length: 6 }, (_, n) => item(`a${n}`, { focus: 'active' }));
  items.push(item('m', { focus: 'monitor' }));
  assert.equal(activeCount(items), 6);
});

test('text columns compare case-insensitively and numerically', () => {
  const items = [item('x', { title: 'US 10' }), item('y', { title: 'us 9' })];
  const out = sortItems(items, 'stories', { column: 'title', dir: 'asc' });
  assert.deepEqual(ids(out), ['y', 'x']);
});

test('unknown status sorts after done', () => {
  const items = [item('w', { status: 'wip' }), item('d', { status: 'done' }), item('b', { status: 'blocked' })];
  const out = sortItems(items, 'stories', { column: 'status', dir: 'asc' });
  assert.deepEqual(ids(out), ['b', 'd', 'w']);
});

test('defaultSort per table', () => {
  assert.deepEqual(defaultSort('now'), { column: 'updated', dir: 'desc' });
  assert.deepEqual(defaultSort('stories'), { column: 'status', dir: 'asc' });
  assert.deepEqual(defaultSort('projects'), { column: 'status', dir: 'asc' });
});

test('sortItems returns a new array and leaves input order alone', () => {
  const items = [item('b', { title: 'b' }), item('a', { title: 'a' })];
  const out = sortItems(items, 'stories', { column: 'title', dir: 'asc' });
  assert.notEqual(out, items);
  assert.deepEqual(ids(items), ['b', 'a']);
});
