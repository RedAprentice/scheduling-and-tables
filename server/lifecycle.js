/** Watchdog: calls onIdle once when no page has heartbeated for too long. */
export function createLifecycle({
  heartbeatMs, byeGraceMs, startupGraceMs, tickMs, maxClients, now = Date.now, onIdle,
}) {
  const clients = new Map();
  let startedAt = now();
  let lastTick = startedAt;
  let everSeen = false;
  let fired = false;
  let timer = null;

  function seen(id) {
    clients.delete(id);
    clients.set(id, now() + heartbeatMs);
    everSeen = true;
    if (clients.size > maxClients) clients.delete(clients.keys().next().value);
  }

  function bye(id) {
    if (!clients.has(id)) return;
    clients.set(id, Math.min(clients.get(id), now() + byeGraceMs));
  }

  function tick() {
    const current = now();
    const slept = current - lastTick > 3 * tickMs;
    lastTick = current;
    if (slept) {
      for (const id of clients.keys()) clients.set(id, current + heartbeatMs);
      startedAt = current;
      return;
    }
    for (const [id, expiresAt] of clients) {
      if (expiresAt <= current) clients.delete(id);
    }
    const noClients = clients.size === 0;
    const graceOver = current - startedAt >= startupGraceMs;
    const hadClientOrGraceOver = everSeen || graceOver;
    const notYetFired = !fired;
    if (noClients && hadClientOrGraceOver && notYetFired) {
      fired = true;
      onIdle();
    }
  }

  function start() {
    if (timer) return;

    timer = setInterval(tick, tickMs);
    timer.unref();
  }

  function stop() {
    clearInterval(timer);
    timer = null;
  }

  return {
    seen, bye, tick, start, stop, stopping: () => fired,
    size: () => clients.size, has: (id) => clients.has(id),
  };
}
