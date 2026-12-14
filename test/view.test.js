import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TABS, COLUMNS, tableFromHash, linkParts, isStale, formatUpdated, homeLabel } from '../public/js/view.js';

test('tableFromHash maps hashes to tabs', () => {
  assert.equal(tableFromHash('#stories'), 'stories');
  assert.equal(tableFromHash('#projects'), 'projects');
  assert.equal(tableFromHash(''), 'now');
  assert.equal(tableFromHash('#bogus'), 'now');
  assert.deepEqual(TABS, ['now', 'stories', 'projects']);
});

test('COLUMNS lists columns per tab', () => {
  assert.deepEqual(COLUMNS.now, ['focus', 'ref', 'title', 'home', 'status', 'nextStep', 'updated']);
  assert.deepEqual(COLUMNS.stories, ['ref', 'title', 'status', 'focus', 'nextStep', 'links', 'notes', 'updated']);
  assert.deepEqual(COLUMNS.projects, ['title', 'status', 'focus', 'nextStep', 'links', 'notes', 'updated']);
});

test('linkParts splits text and URLs', () => {
  assert.deepEqual(linkParts('PR #42 https://example.com/pr/42'),
    [{ text: 'PR #42 ' }, { url: 'https://example.com/pr/42' }]);
});

test('linkParts drops trailing punctuation', () => {
  assert.deepEqual(linkParts('see https://x.test/a). next'),
    [{ text: 'see ' }, { url: 'https://x.test/a' }, { text: '). next' }]);
});

test('linkParts keeps markup as plain text', () => {
  const s = '<img src=x onerror=alert(1)> &amp;';
  assert.deepEqual(linkParts(s), [{ text: s }]);
});

test('linkParts handles empty text and several URLs', () => {
  assert.deepEqual(linkParts(''), []);
  assert.deepEqual(linkParts('http://a.test, https://b.test'),
    [{ url: 'http://a.test' }, { text: ', ' }, { url: 'https://b.test' }]);
});

test('isStale after 7 days unless done', () => {
  const now = Date.parse('2026-12-11T12:00:00.000Z');
  const day = 86400000;
  const at = (days, status = 'todo') => ({ status, updated: new Date(now - days * day).toISOString() });
  assert.equal(isStale(at(8), now, 7), true);
  assert.equal(isStale(at(6), now, 7), false);
  assert.equal(isStale(at(8, 'done'), now, 7), false);
  assert.equal(isStale({ status: 'todo', updated: 'garbage' }, now, 7), false);
});

test('homeLabel and formatUpdated', () => {
  assert.equal(homeLabel('stories'), 'Story');
  assert.equal(homeLabel('projects'), 'Project');
  assert.match(formatUpdated('2026-12-11T17:05:00.000Z'), /^2026-12-1[01] \d\d:\d\d$/);
  assert.equal(formatUpdated('nope'), 'nope');
});
