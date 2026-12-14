// Pure data-model logic shared by the server and the page.

export const SCHEMA_VERSION = 1;
export const TABLES = ['stories', 'projects'];
export const STATUSES = ['todo', 'in_progress', 'waiting', 'blocked', 'done'];
export const FOCUSES = ['none', 'active', 'monitor'];
export const ITEM_KEYS = ['id', 'table', 'ref', 'title', 'status', 'focus', 'nextStep',
  'links', 'notes', 'created', 'updated', 'archived'];
export const EDITABLE_FIELDS = ['ref', 'title', 'status', 'focus', 'nextStep', 'links', 'notes'];
export const ACTIVE_LIMIT = 5;

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const ID_LENGTH = 6;

/** True for a non-null, non-array object. */
export function isPlainObject(value) {
  const objectType = typeof value === 'object';
  const notNull = value !== null;
  const notArray = !Array.isArray(value);
  return objectType && notNull && notArray;
}

function itemDefaults(iso) {
  return {
    table: 'projects', ref: '', title: '', status: 'todo', focus: 'none', nextStep: '',
    links: '', notes: '', created: iso, updated: iso, archived: false,
  };
}

// Returns a copy with missing item fields defaulted; present values are untouched.
export function normalize(raw, fallbackIso) {
  if (!isPlainObject(raw) || !Array.isArray(raw.items)) {
    throw new Error('tasks.json has no "items" list');
  }
  const defaults = itemDefaults(fallbackIso);
  const items = raw.items.map(item => (isPlainObject(item)
    ? { ...defaults, ...structuredClone(item) }
    : structuredClone(item)));
  const data = { ...structuredClone(raw), items };
  if (data.schemaVersion === undefined) data.schemaVersion = SCHEMA_VERSION;
  return data;
}

// Returns a 6-character [a-z0-9] id that is not in `existing`.
export function newId(existing) {
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(ID_LENGTH));
    let id = '';
    for (const b of bytes) id += ID_CHARS[b % ID_CHARS.length];
    if (!existing.has(id)) return id;
  }
}

// Gives every object item without an id a new one; returns a new object.
export function assignMissingIds(data) {
  const out = structuredClone(data);
  const used = new Set(out.items.filter(isPlainObject).map(i => i.id).filter(id => id !== undefined));
  for (const item of out.items) {
    if (isPlainObject(item) && item.id === undefined) {
      item.id = newId(used);
      used.add(item.id);
    }
  }
  return out;
}

// Sorted ids that appear more than once, each listed once.
export function duplicateIds(items) {
  const seen = new Set();
  const dupes = new Set();
  for (const item of items) {
    if (!isPlainObject(item) || item.id === undefined) continue;
    if (seen.has(item.id)) dupes.add(item.id);
    seen.add(item.id);
  }
  return [...dupes].sort();
}

// Names of table/status/focus whose value is outside its enum.
export function invalidFields(item) {
  const checks = [['table', TABLES], ['status', STATUSES], ['focus', FOCUSES]];
  return checks.filter(([name, allowed]) => !allowed.includes(item[name])).map(([name]) => name);
}

function orderItemKeys(item) {
  const known = ITEM_KEYS.filter(k => k in item);
  const unknown = Object.keys(item).filter(k => !ITEM_KEYS.includes(k));
  return Object.fromEntries([...known, ...unknown].map(k => [k, item[k]]));
}

function compareStrings(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function compareItems(a, b) {
  const byCreated = compareStrings(String(a.created ?? ''), String(b.created ?? ''));
  return byCreated || compareStrings(String(a.id ?? ''), String(b.id ?? ''));
}

// Canonical file text: fixed key order, stable item order, 2-space indent, final newline.
export function serialize(data) {
  const objects = data.items.filter(isPlainObject).map(orderItemKeys).sort(compareItems);
  const others = data.items.filter(x => !isPlainObject(x));
  const rest = Object.entries(data).filter(([k]) => k !== 'schemaVersion' && k !== 'items');
  const out = {
    schemaVersion: data.schemaVersion ?? SCHEMA_VERSION,
    items: [...objects, ...others],
    ...Object.fromEntries(rest),
  };
  return JSON.stringify(out, null, 2) + '\n';
}

const ENUM_FIELDS = { status: STATUSES, focus: FOCUSES };

function fieldError(field, value) {
  if (!EDITABLE_FIELDS.includes(field)) return `unknown field "${field}"`;
  if (field in ENUM_FIELDS && !ENUM_FIELDS[field].includes(value)) return `invalid ${field} "${value}"`;
  if (typeof value !== 'string') return `value for "${field}" must be a string`;
  return null;
}

function targetError(data, id) {
  if (typeof id !== 'string') return `unknown id "${id}"`;
  const matches = data.items.filter(i => isPlainObject(i) && i.id === id);
  if (matches.length === 0) return `unknown id "${id}"`;
  if (matches.length > 1) return `duplicate id "${id}"; fix tasks.json`;
  return null;
}

function opError(data, op) {
  const kind = isPlainObject(op) ? op.op : undefined;
  if (kind === 'set') return targetError(data, op.id) ?? fieldError(op.field, op.value);
  if (kind === 'archive' || kind === 'restore') return targetError(data, op.id);
  if (kind === 'add') {
    if (!TABLES.includes(op.table)) return `invalid table "${op.table}"`;
    const fields = op.fields ?? {};
    for (const [field, value] of Object.entries(fields)) {
      const error = fieldError(field, value);
      if (error) return error;
    }
    return null;
  }
  return `unknown op "${kind}"`;
}

// First error message for the batch, or null. Ops are checked against `data` as given.
export function validateOps(data, ops) {
  if (!Array.isArray(ops) || ops.length === 0) return 'ops must be a non-empty array';
  for (const op of ops) {
    const error = opError(data, op);
    if (error) return error;
  }
  return null;
}

function setStamped(item, field, value, now) {
  if (item[field] === value) return;
  item[field] = value;
  item.updated = now;
}

// Applies validated ops to a clone; returns {data, added} with the new ids.
export function applyOps(data, ops, { now, makeId }) {
  const out = structuredClone(data);
  const ids = new Set(out.items.filter(isPlainObject).map(i => i.id).filter(id => id !== undefined));
  const added = [];
  for (const op of ops) {
    if (op.op === 'add') {
      const id = makeId(ids);
      ids.add(id);
      added.push(id);
      out.items.push({ ...itemDefaults(now), table: op.table, ...op.fields, id });
      continue;
    }
    const item = out.items.find(i => isPlainObject(i) && i.id === op.id);
    if (op.op === 'set') setStamped(item, op.field, op.value, now);
    else setStamped(item, 'archived', op.op === 'archive', now);
  }
  return { data: out, added };
}
