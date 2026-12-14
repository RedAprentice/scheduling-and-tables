export const STATUS_ORDER = ['blocked', 'in_progress', 'waiting', 'todo', 'done'];
const FOCUS_ORDER = ['active', 'monitor', 'none'];

/** Default sort for a tab. */
export function defaultSort(table) {
  return table === 'now' ? { column: 'updated', dir: 'desc' } : { column: 'status', dir: 'asc' };
}

function rank(order, value) {
  const at = order.indexOf(value);
  return at === -1 ? order.length : at;
}

function compareText(a, b) {
  return String(a ?? '').localeCompare(String(b ?? ''), undefined, { sensitivity: 'base', numeric: true });
}

function compareColumn(column, a, b) {
  if (column === 'status') return rank(STATUS_ORDER, a.status) - rank(STATUS_ORDER, b.status);
  if (column === 'focus') return rank(FOCUS_ORDER, a.focus) - rank(FOCUS_ORDER, b.focus);
  if (column === 'updated') return compareText(a.updated, b.updated);
  if (column === 'home') return compareText(a.table, b.table);
  return compareText(a[column], b[column]);
}

/** Returns a sorted copy; ties go to newest updated, then id. */
export function sortItems(items, table, { column, dir }) {
  const sign = dir === 'desc' ? -1 : 1;
  const compare = (a, b) => {
    if (table === 'now') {
      const group = rank(FOCUS_ORDER, a.focus) - rank(FOCUS_ORDER, b.focus);
      if (group !== 0) return group;
    }
    const byColumn = sign * compareColumn(column, a, b);
    if (byColumn !== 0) return byColumn;
    const byUpdated = compareText(b.updated, a.updated);
    if (byUpdated !== 0) return byUpdated;
    return compareText(a.id, b.id);
  };
  return [...items].sort(compare);
}

/** Open items with focus active or monitor; same objects. */
export function nowItems(items) {
  return items.filter((item) => {
    const focused = item.focus === 'active' || item.focus === 'monitor';
    const open = item.archived !== true && item.status !== 'done';
    return focused && open;
  });
}

/** Number of active items on the Now tab; not capped. */
export function activeCount(items) {
  return nowItems(items).filter((item) => item.focus === 'active').length;
}
