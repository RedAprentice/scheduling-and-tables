import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLifecycle } from '../server/lifecycle.js';

const TICK = 5000;

function setup() {
  let t = 0;
  const state = { idle: 0 };
  const lc = createLifecycle({
    heartbeatMs: 60000,
    byeGraceMs: 5000,
    startupGraceMs: 120000,
    tickMs: TICK,
    maxClients: 100,
    now: () => t,
    onIdle: () => { state.idle += 1; },
  });
  const advance = (ms) => {
    for (let spent = 0; spent < ms; spent += TICK) {
      t += TICK;
      lc.tick();
    }
  };
  return { lc, state, advance, skip: (ms) => { t += ms; }, clock: () => t };
}

test('exits after the startup grace when no page ever connects', () => {
  const { state, advance } = setup();
  advance(115000);
  assert.equal(state.idle, 0);
  advance(5000);
  assert.equal(state.idle, 1);
  advance(60000);
  assert.equal(state.idle, 1);
});

test('one client heartbeating every 2 s keeps it up for 10 minutes', () => {
  const { lc, state, skip } = setup();
  for (let elapsed = 0; elapsed < 600000; elapsed += 2000) {
    skip(2000);
    lc.seen('a');
    lc.tick();
  }
  assert.equal(state.idle, 0);
  assert.equal(lc.size(), 1);
});

test('exits within 65 s after the last heartbeat', () => {
  const { lc, state, advance } = setup();
  lc.seen('a');
  advance(55000);
  assert.equal(state.idle, 0);
  advance(10000);
  assert.equal(state.idle, 1);
});

test('bye with no new heartbeat exits after the grace', () => {
  const { lc, state, advance } = setup();
  lc.seen('a');
  lc.bye('a');
  advance(10000);
  assert.equal(state.idle, 1);
});

test('bye then a new page heartbeat stays up (refresh)', () => {
  const { lc, state, advance, skip } = setup();
  lc.seen('a');
  lc.bye('a');
  skip(2000);
  lc.seen('b');
  advance(30000);
  assert.equal(state.idle, 0);
  assert.equal(lc.has('a'), false);
  assert.equal(lc.has('b'), true);
});

test('a sleep gap does not exit', () => {
  const { lc, state, advance, skip } = setup();
  lc.seen('a');
  skip(3_600_000);
  lc.tick();
  assert.equal(state.idle, 0);
  assert.equal(lc.size(), 1);
  advance(65000);
  assert.equal(state.idle, 1);
});

test('the client map is capped at 100, oldest dropped', () => {
  const { lc } = setup();
  for (let i = 0; i < 150; i += 1) lc.seen(`c${i}`);
  assert.equal(lc.size(), 100);
  assert.equal(lc.has('c0'), false);
  assert.equal(lc.has('c149'), true);
});

test('two tabs: one closing does not stop the server', () => {
  const { lc, state, skip } = setup();
  lc.seen('a');
  lc.seen('b');
  lc.bye('a');
  for (let elapsed = 0; elapsed < 60000; elapsed += 2000) {
    skip(2000);
    lc.seen('b');
    lc.tick();
  }
  assert.equal(state.idle, 0);
  assert.equal(lc.has('a'), false);
  assert.equal(lc.has('b'), true);
});

test('start twice then stop leaves no running interval', async () => {
  let clockReads = 0;
  const lc = createLifecycle({
    heartbeatMs: 60000,
    byeGraceMs: 5000,
    startupGraceMs: 120000,
    tickMs: 5,
    maxClients: 100,
    now: () => { clockReads += 1; return 0; },
    onIdle: () => {},
  });
  lc.start();
  lc.start();
  await new Promise((resolve) => setTimeout(resolve, 30));
  lc.stop();
  const readsAtStop = clockReads;
  assert.ok(readsAtStop > 0);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(clockReads, readsAtStop);
});

test('stopping() turns true once onIdle has fired', () => {
  const { lc, state, advance } = setup();
  assert.equal(lc.stopping(), false);
  advance(120000);
  assert.equal(state.idle, 1);
  assert.equal(lc.stopping(), true);
});
