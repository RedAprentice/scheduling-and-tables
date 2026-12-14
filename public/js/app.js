// Task Board page: polls the server, renders the three tables and edits them in place.
import {
  ACTIVE_LIMIT, EDITABLE_FIELDS, FOCUSES, STATUSES, duplicateIds, invalidFields, isPlainObject,
} from '/js/model.js';
import { activeCount, defaultSort, nowItems, sortItems } from '/js/sort.js';
import {
  COLUMNS, TABS, formatUpdated, homeLabel, isStale, linkParts, tableFromHash,
} from '/js/view.js';

const FETCH_TIMEOUT_MS = 5000;
const PRESS_HOLD_MS = 1000;
const SELECT_HOLD_MS = 10000;
const SORT_KEY = 'taskBoard.sort.v1';
const DEFAULT_CONFIG = Object.freeze({ pollMs: 2000, staleDays: 7 });
const SERVER_STOPPED = 'Server stopped — run the Task Board shortcut';
const COLUMN_LABELS = {
  focus: 'Focus', ref: 'Ref', title: 'Title', home: 'Home', status: 'Status',
  nextStep: 'Next step', links: 'Links', notes: 'Notes', updated: 'Updated',
};
const STATUS_LABELS = {
  todo: 'To do', in_progress: 'In progress', waiting: 'Waiting', blocked: 'Blocked', done: 'Done',
};
const FOCUS_LABELS = { none: 'None', active: 'Active', monitor: 'Monitor' };
const ENUMS = { status: STATUSES, focus: FOCUSES };
const ENUM_LABELS = { status: STATUS_LABELS, focus: FOCUS_LABELS };
const TEXT_FIELDS = EDITABLE_FIELDS.filter((field) => !(field in ENUMS));
const TEXT_EDITOR = 'td[data-field] input, td[data-field] textarea';
const LOCKS = {
  readOnly: 'Read-only until tasks.json loads again',
  noId: 'No id yet: the next save from the page gives it one',
  badId: 'Its id is not text: fix tasks.json to edit this row',
  duplicate: 'Duplicate id: fix tasks.json to edit this row',
};

const clientId = crypto.randomUUID();
const main = document.querySelector('main');
const tabbar = document.querySelector('nav.tabbar');
const bannerBox = document.getElementById('banners');
const sections = Object.fromEntries(TABS.map((tab) => [tab, document.getElementById(`tab-${tab}`)]));

const state = {
  config: DEFAULT_CONFIG,
  version: null,
  items: [],
  duplicates: new Set(),
  readOnly: false,
  renderPending: false,
  tab: 'now',
  sort: loadSort(),
  showArchived: { stories: false, projects: false },
  doneOpen: { stories: false, projects: false },
  banners: { server: null, data: null, duplicates: null, op: null },
  pendingGoto: null,
};
let shownBanners = '[]';
let editor = null; // the one cell being edited: {input, cell, item, table, field, baseline, cancelled}
let pressTimer = null; // set from a press in main until just after its click
let adding = false; // an add is in flight; the add buttons stay disabled until it answers
const selectUse = { select: null, at: 0, changed: false }; // the user's last select interaction

const homeTable = (item) => (item.table === 'stories' ? 'stories' : 'projects');
const positiveOr = (value, fallback) => (Number.isFinite(value) && value > 0 ? value : fallback);
const spanOf = (table) => COLUMNS[table].length + 1; // + the actions column

function el(tag, className = '', text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  return node;
}

// ---- Server ----

/** Fetch with a 5 s abort; resolves {status, body}, body null when not JSON. */
async function request(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...options, cache: 'no-store', signal: controller.signal });
    const body = await response.json().catch(() => null);
    return { status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}

/** GETs JSON; throws unless the answer is 200 with a JSON body. */
async function getJson(url) {
  const { status, body } = await request(url);
  const ok = status === 200 && body !== null;
  if (!ok) throw new Error(`GET ${url} answered ${status}`);
  return body;
}

async function loadConfig() {
  try {
    const body = await getJson('/api/config');
    return {
      pollMs: positiveOr(body.pollMs, DEFAULT_CONFIG.pollMs),
      staleDays: positiveOr(body.staleDays, DEFAULT_CONFIG.staleDays),
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

/** One heartbeat; fetches tasks only on a new version. The next poll is scheduled whatever throws. */
async function poll() {
  try {
    const known = state.version;
    let payload = null;
    try {
      const { version } = await getJson(`/api/version?client=${encodeURIComponent(clientId)}`);
      if (version !== known) payload = await getJson('/api/tasks');
      setBanner('server', null);
    } catch {
      setBanner('server', SERVER_STOPPED);
    }
    // A save answered meanwhile is newer than this payload; the next poll compares again.
    if (payload && state.version === known) applyTasks(payload);
    flushRender(); // a hold that ended since the last tick lets pending data through
  } finally {
    setTimeout(poll, state.config.pollMs);
  }
}

/** Takes a {version, data} or {version, error} answer; an error keeps the last good items. */
function applyTasks(payload) {
  const failed = payload.error !== undefined;
  state.readOnly = failed;
  setBanner('data', failed ? String(payload.error) : null);
  if (!failed) {
    state.items = payload.data.items.filter(isPlainObject);
    const dupes = duplicateIds(state.items);
    state.duplicates = new Set(dupes);
    const text = `Duplicate ids in tasks.json: ${dupes.join(', ')} — fix the file to edit those rows`;
    setBanner('duplicates', dupes.length > 0 ? text : null);
  }
  requestRender();
  state.version = payload.version; // only after the render, so a render error retries
}

/** POSTs ops; applies a 200 answer, else shows a banner (with `typed` text, if any) and returns null. */
async function postOps(ops, typed = null) {
  let answer = null;
  try {
    answer = await request('/api/ops', {
      method: 'POST',
      headers: { 'X-Board': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ops }),
    });
  } catch {
    answer = null;
  }
  const applied = answer?.status === 200 && isPlainObject(answer.body?.data);
  if (applied) {
    setBanner('op', null);
    applyTasks(answer.body);
    return answer.body;
  }
  const error = answer?.body?.error;
  const reason = answer === null ? 'the server did not answer' : `the server answered ${answer.status}`;
  if (typed) {
    const why = typeof error === 'string' ? error : reason;
    setBanner('op', `Could not save ${typed.label}: ${why}. Your text: ${typed.text}`);
  } else {
    setBanner('op', typeof error === 'string' ? error : `Could not save: ${reason}`);
  }
  requestRender(); // puts back what the server holds
  return null;
}

/** POSTs ops (see postOps); resolves true when the server applied them. */
async function sendOps(ops, typed = null) {
  return (await postOps(ops, typed)) !== null;
}

function sayBye() {
  navigator.sendBeacon(`/api/bye?client=${encodeURIComponent(clientId)}`);
}

// ---- Banners ----

function setBanner(kind, text) {
  state.banners[kind] = text;
  renderBanners();
}

/** Redraws #banners only when the set of messages changed. */
function renderBanners() {
  const shown = Object.entries(state.banners).filter(([, text]) => text !== null);
  const key = JSON.stringify(shown);
  if (key === shownBanners) return;
  shownBanners = key;
  bannerBox.replaceChildren(...shown.map(([kind, text]) => {
    const banner = el('div', 'banner', text);
    banner.dataset.kind = kind;
    return banner;
  }));
}

// ---- Sorting ----

function validSort(table, value) {
  const knownColumn = COLUMNS[table].includes(value?.column);
  const knownDir = value?.dir === 'asc' || value?.dir === 'desc';
  return knownColumn && knownDir ? { column: value.column, dir: value.dir } : null;
}

/** Stored sort per tab; anything unknown falls back to defaultSort. */
function loadSort() {
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(SORT_KEY));
  } catch {
    stored = null;
  }
  return Object.fromEntries(TABS.map((tab) => [tab, validSort(tab, stored?.[tab]) ?? defaultSort(tab)]));
}

function saveSort() {
  try {
    localStorage.setItem(SORT_KEY, JSON.stringify(state.sort));
  } catch {
    // Storage blocked or full: the sort still applies until reload.
  }
}

function sortBy(table, column) {
  const current = state.sort[table];
  const reversed = current.dir === 'asc' ? 'desc' : 'asc';
  const firstDir = column === 'updated' ? 'desc' : 'asc';
  state.sort[table] = { column, dir: current.column === column ? reversed : firstDir };
  saveSort();
  renderSection(table, renderContext());
}

// ---- Render timing: data renders wait for a text editor, a press, or a select in use ----

function renderHeld(focused) {
  const inEditor = focused instanceof Element && focused.matches(TEXT_EDITOR);
  const pressing = pressTimer !== null;
  const selectInUse = selectHeld(focused);
  return inEditor || pressing || selectInUse;
}

/** A focused select holds renders (its popup may be open) until it changes, ages out or the window blurs. */
function selectHeld(focused) {
  const lastUsed = selectUse.select !== null && focused === selectUse.select;
  const windowFocused = document.hasFocus();
  const unchanged = !selectUse.changed;
  const recent = performance.now() - selectUse.at < SELECT_HOLD_MS;
  return lastUsed && windowFocused && unchanged && recent;
}

/** Notes a pointer or key interaction with a select; `changed` marks a change event. */
function touchSelect(select, changed = false) {
  selectUse.select = select;
  selectUse.at = performance.now();
  selectUse.changed = changed;
}

/** Renders pending data unless held; `focused` is the element that has or is getting focus. */
function flushRender(focused = document.activeElement) {
  if (state.renderPending && !renderHeld(focused)) renderTables(focused);
}

function requestRender() {
  state.renderPending = true;
  flushRender();
}

/** A render between press and click would replace the pressed row and drop the click. */
function onPress(event) {
  const select = event.target.closest('td[data-field] select');
  if (select) touchSelect(select);
  clearTimeout(pressTimer);
  pressTimer = setTimeout(endPress, PRESS_HOLD_MS); // in case the release never arrives
}

function onRelease() {
  if (pressTimer === null) return;
  clearTimeout(pressTimer);
  pressTimer = setTimeout(endPress); // runs after this release's click
}

function endPress() {
  pressTimer = null;
  flushRender();
}

// ---- Rendering ----

function renderContext() {
  return { nowMs: Date.now(), inNow: new Set(nowItems(state.items)) };
}

/** The data render: rebuilds every table from state.items; a focused select keeps focus. */
function renderTables(focused = document.activeElement) {
  state.renderPending = false;
  editor = null; // its cell is about to be replaced
  const spot = focusedSelectSpot(focused);
  try {
    const context = renderContext();
    for (const table of TABS) renderSection(table, context);
    document.body.classList.toggle('read-only', state.readOnly);
    updateAddButtons();
  } catch (err) {
    state.version = null; // the next poll fetches and renders again
    throw err;
  }
  if (spot) findCell(spot)?.querySelector('select')?.focus({ preventScroll: true });
}

/** Table, row id and field of `focused` when it is a cell select, or null. */
function focusedSelectSpot(focused) {
  const isSelect = focused instanceof Element && focused.matches('td[data-field] select');
  if (!isSelect) return null;
  const table = focused.closest('section').dataset.table;
  return { table, id: focused.closest('tr[data-id]').dataset.id, field: focused.closest('td').dataset.field };
}

function updateAddButtons() {
  const disabled = state.readOnly || adding;
  for (const button of main.querySelectorAll('[data-action="add"]')) button.disabled = disabled;
}

function renderSection(table, context) {
  const section = sections[table];
  markSort(section, state.sort[table]);
  if (table === 'now') {
    renderNow(section, context);
    return;
  }
  const showArchived = state.showArchived[table];
  const shown = state.items.filter((item) => {
    const inTable = homeTable(item) === table;
    const visible = showArchived || item.archived !== true;
    return inTable && visible;
  });
  const sorted = sortItems(shown, table, state.sort[table]);
  const open = sorted.filter((item) => item.status !== 'done');
  const done = sorted.filter((item) => item.status === 'done');
  const toRow = (item) => buildRow(item, table, context);
  const placeholder = emptyRow(table, `No open ${table}.`);
  section.querySelector('tbody.rows').replaceChildren(...(open.length > 0 ? open.map(toRow) : [placeholder]));
  section.querySelector('tbody.done-rows').replaceChildren(...done.map(toRow));
  section.querySelector('[data-action="toggle-done"]').textContent = `${done.length} done`;
  section.querySelector('tbody.done-toggle').hidden = done.length === 0;
}

function renderNow(section, context) {
  const sorted = sortItems(nowItems(state.items), 'now', state.sort.now);
  const rows = [
    ...groupRows('Active', sorted.filter((item) => item.focus === 'active'), context),
    ...groupRows('Monitor', sorted.filter((item) => item.focus === 'monitor'), context),
  ];
  const placeholder = emptyRow('now', 'Nothing in focus. Set an item\'s Focus to Active or Monitor.');
  section.querySelector('tbody.rows').replaceChildren(...(rows.length > 0 ? rows : [placeholder]));
  const count = activeCount(state.items);
  const counter = section.querySelector('.active-count');
  counter.textContent = `Active ${count} / ${ACTIVE_LIMIT}`;
  counter.classList.toggle('over', count > ACTIVE_LIMIT);
}

function groupRows(label, items, context) {
  if (items.length === 0) return [];
  const row = el('tr', 'group');
  const head = el('th', '', label);
  head.colSpan = spanOf('now');
  head.scope = 'rowgroup';
  row.append(head);
  return [row, ...items.map((item) => buildRow(item, 'now', context))];
}

function emptyRow(table, text) {
  const row = el('tr', 'empty');
  const cell = el('td', '', text);
  cell.colSpan = spanOf(table);
  row.append(cell);
  return row;
}

function markSort(section, sort) {
  for (const head of section.querySelectorAll('th[data-col]')) {
    if (head.dataset.col !== sort.column) head.removeAttribute('aria-sort');
    else head.setAttribute('aria-sort', sort.dir === 'asc' ? 'ascending' : 'descending');
  }
}

// ---- Cells: each builds one td from an item; text goes in via textContent or .value only ----

function textCell(item, info, column) {
  return el('td', '', String(item[column] ?? ''));
}

function badge(kind, tip) {
  const node = el('span', `badge ${kind}`, kind);
  node.title = tip;
  return node;
}

function titleCell(item, info) {
  const cell = textCell(item, info, 'title');
  if (info.invalid.includes('table')) cell.append(badge('invalid', 'Table is not stories or projects'));
  return cell;
}

function option(value, label, disabled) {
  const node = el('option', '', label);
  node.value = value;
  node.disabled = disabled;
  return node;
}

/** A select over the field's enum; a value outside it shows as a selected, disabled option. */
function enumSelect(item, field) {
  const select = el('select', field === 'status' ? 'pill' : '');
  select.setAttribute('aria-label', COLUMN_LABELS[field]);
  const value = String(item[field] ?? '');
  if (!ENUMS[field].includes(item[field])) select.append(option(value, value, true));
  for (const name of ENUMS[field]) select.append(option(name, ENUM_LABELS[field][name], false));
  select.value = value;
  return select;
}

function statusCell(item, info) {
  const valid = !info.invalid.includes('status');
  const cell = el('td');
  const label = valid ? STATUS_LABELS[item.status] : String(item.status ?? '');
  cell.append(info.locked ? el('span', 'pill', label) : enumSelect(item, 'status'));
  if (!valid) cell.append(badge('invalid', 'Not a valid status'));
  return cell;
}

function gotoLink(item, tab, label) {
  const link = el('a', 'goto', label);
  link.href = `#${tab}`;
  link.dataset.goto = String(item.id ?? '');
  return link;
}

function focusCell(item, info) {
  const valid = !info.invalid.includes('focus');
  const cell = el('td');
  const label = valid ? FOCUS_LABELS[item.focus] : String(item.focus ?? '');
  const marker = valid ? `focus focus-${item.focus}` : 'focus';
  if (info.locked) cell.append(el('span', marker, label));
  else cell.append(el('span', marker), enumSelect(item, 'focus'));
  if (!valid) cell.append(badge('invalid', 'Not a valid focus'));
  if (info.table !== 'now' && info.inNow.has(item)) cell.append(gotoLink(item, 'now', 'Now'));
  return cell;
}

function homeCell(item) {
  const cell = el('td');
  cell.append(gotoLink(item, homeTable(item), homeLabel(item.table)));
  return cell;
}

function linksCell(item) {
  const cell = el('td');
  for (const part of linkParts(String(item.links ?? ''))) {
    if (part.url === undefined) {
      cell.append(part.text);
      continue;
    }
    const link = el('a', 'ext', part.url);
    link.href = part.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    cell.append(link);
  }
  return cell;
}

function updatedCell(item, info) {
  const cell = el('td', '', String(formatUpdated(item.updated) ?? ''));
  if (typeof item.updated === 'string') cell.title = item.updated;
  if (isStale(item, info.nowMs, state.config.staleDays)) cell.append(badge('stale', 'Not updated recently'));
  return cell;
}

const CELLS = {
  title: titleCell, status: statusCell, focus: focusCell,
  home: homeCell, links: linksCell, updated: updatedCell,
};

/** Why a row cannot be edited, or null when it can. */
function lockReason(item) {
  if (state.readOnly) return LOCKS.readOnly;
  if (item.id === undefined) return LOCKS.noId;
  if (typeof item.id !== 'string') return LOCKS.badId;
  return state.duplicates.has(item.id) ? LOCKS.duplicate : null;
}

function rowInfo(item, table, context) {
  return { ...context, table, invalid: invalidFields(item), locked: lockReason(item) };
}

function buildCell(item, column, info) {
  const cell = (CELLS[column] ?? textCell)(item, info, column);
  cell.dataset.field = column;
  if (TEXT_FIELDS.includes(column) && !info.locked) cell.classList.add('editable');
  return cell;
}

/** × archives an open row; an archived row gets Restore. Locked rows get neither. */
function actionCell(item, info) {
  const cell = el('td', 'actions');
  if (info.locked) return cell;
  const archived = item.archived === true;
  const button = el('button', 'row-action', archived ? 'Restore' : '×');
  button.type = 'button';
  button.dataset.action = archived ? 'restore' : 'archive';
  if (!archived) {
    button.title = 'Archive';
    button.setAttribute('aria-label', 'Archive');
  }
  cell.append(button);
  return cell;
}

/** One tr[data-id] with a td[data-field] per column, then the actions cell. */
function buildRow(item, table, context) {
  const info = rowInfo(item, table, context);
  const row = el('tr', info.invalid.includes('status') ? 'st-invalid' : `st-${item.status}`);
  row.dataset.id = String(item.id ?? '');
  if (item.archived === true) row.classList.add('archived');
  if (info.locked) {
    row.classList.add('locked');
    row.title = info.locked;
  }
  row.append(...COLUMNS[table].map((column) => buildCell(item, column, info)), actionCell(item, info));
  return row;
}

// ---- Editing ----

function findRow(table, id) {
  return [...sections[table].querySelectorAll('tr[data-id]')].find((row) => row.dataset.id === id);
}

function findCell({ table, id, field }) {
  return findRow(table, id)?.querySelector(`td[data-field="${field}"]`);
}

/** Swaps a text cell's content for an input holding the raw value (a textarea if it has line breaks). */
function openEditor(cell) {
  if (editor) endEdit();
  const item = state.items.find((candidate) => candidate.id === cell.parentElement.dataset.id);
  if (!item || lockReason(item)) return;
  const field = cell.dataset.field;
  const raw = String(item[field] ?? '');
  const input = el(/[\r\n]/.test(raw) ? 'textarea' : 'input', 'cell-editor');
  input.value = raw;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', COLUMN_LABELS[field]);
  cell.replaceChildren(input);
  const table = cell.closest('section').dataset.table;
  editor = { input, cell, item, table, field, baseline: input.value, cancelled: false };
  input.focus();
}

/** Puts the cell back as text and sends `set` if the value changed; returns whether it sent. */
function endEdit() {
  const { input, cell, item, table, field, baseline, cancelled } = editor;
  editor = null;
  const value = input.value;
  const changed = !cancelled && value !== baseline;
  const shown = changed ? { ...item, [field]: value } : item;
  cell.replaceWith(buildCell(shown, field, rowInfo(shown, table, renderContext())));
  if (changed) sendOps([{ op: 'set', id: item.id, field, value }], { label: COLUMN_LABELS[field], text: value });
  return changed;
}

function onCellClick(target) {
  const cell = target.closest('td[data-field]');
  const textField = TEXT_FIELDS.includes(cell?.dataset.field);
  const onLink = target.closest('a') !== null;
  const alreadyOpen = cell !== null && cell === editor?.cell;
  if (textField && !onLink && !alreadyOpen) openEditor(cell);
}

/** Adds an empty row and opens its title editor, unless another cell's edit opened meanwhile. */
async function addRow(table, button) {
  if (adding) return;
  const hadFocus = document.activeElement === button;
  adding = true;
  updateAddButtons(); // disabling also blurs the button
  let answer = null;
  try {
    answer = await postOps([{ op: 'add', table, fields: {} }]);
  } finally {
    adding = false;
    updateAddButtons();
  }
  const focusLost = hadFocus && document.activeElement === document.body;
  if (answer === null && focusLost) button.focus(); // a failed add leaves keyboard focus where it was
  const id = answer?.added?.[0];
  if (id === undefined || editor) return; // an open edit is never dropped; the row shows when it ends
  if (state.renderPending) renderTables(); // the new row must exist before its editor opens
  const cell = findCell({ table, id, field: 'title' });
  if (cell) openEditor(cell);
}

// ---- Tabs and navigation ----

function showTab(tab) {
  state.tab = tab;
  for (const [name, section] of Object.entries(sections)) section.hidden = name !== tab;
  for (const link of tabbar.querySelectorAll('a[data-tab]')) {
    if (link.dataset.tab === tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  // A hidden row's animation is cancelled, not ended, so drop the class here.
  for (const row of main.querySelectorAll('tr.flash')) row.classList.remove('flash');
}

/** Scrolls the pending goto row to the center and flashes it. */
function revealPending() {
  const id = state.pendingGoto;
  state.pendingGoto = null;
  const row = id ? findRow(state.tab, id) : undefined;
  if (!row) {
    window.scrollTo(0, 0);
    return;
  }
  row.classList.remove('flash');
  row.scrollIntoView({ block: 'center' }); // also flushes styles, so the flash restarts
  row.classList.add('flash');
}

function onHashChange() {
  document.activeElement?.blur(); // an open edit commits before the tab switches
  showTab(tableFromHash(location.hash));
  if (state.pendingGoto === null) window.scrollTo(0, 0);
  else revealPending();
}

function followGoto(event, link) {
  const modified = ['ctrlKey', 'metaKey', 'shiftKey', 'altKey'].some((key) => event[key]);
  if (modified) return;
  state.pendingGoto = link.dataset.goto;
  if (tableFromHash(link.hash) !== state.tab) return; // the hashchange reveals the row
  event.preventDefault();
  revealPending();
}

function showDone(table) {
  const section = sections[table];
  const open = state.doneOpen[table];
  section.querySelector('tbody.done-rows').hidden = !open;
  section.querySelector('[data-action="toggle-done"]').setAttribute('aria-expanded', String(open));
}

// ---- Delegated listeners, attached once ----

function onSectionClick(event, table) {
  const target = event.target;
  const goto = target.closest('a.goto');
  if (goto) {
    followGoto(event, goto);
    return;
  }
  const head = target.closest('th[data-col]');
  if (head) {
    sortBy(table, head.dataset.col);
    return;
  }
  const control = target.closest('[data-action]');
  const action = control?.dataset.action;
  if (action === 'show-archived') {
    state.showArchived[table] = control.checked;
    renderSection(table, renderContext());
  } else if (action === 'toggle-done') {
    state.doneOpen[table] = !state.doneOpen[table];
    showDone(table);
  } else if (action === 'add') {
    addRow(table, control);
  } else if (action === 'archive' || action === 'restore') {
    sendOps([{ op: action, id: control.closest('tr[data-id]').dataset.id }]);
  } else {
    onCellClick(target);
  }
}

/** A select's change sends `set`; the answer renders at once and the select keeps focus. */
function onSectionChange(event) {
  const select = event.target.closest('td[data-field] select');
  if (!select) return;
  touchSelect(select, true);
  const id = select.closest('tr[data-id]').dataset.id;
  sendOps([{ op: 'set', id, field: select.closest('td').dataset.field, value: select.value }]);
}

/** Enter (Shift+Enter in a textarea adds a line) commits, Escape cancels; both end by blurring. */
function onSectionKeyDown(event) {
  const select = event.target.closest('td[data-field] select');
  if (select && event.key !== 'Tab') touchSelect(select); // Tab only leaves it
  const input = editor?.input;
  if (event.target !== input || event.isComposing) return;
  const newline = input.tagName === 'TEXTAREA' && event.shiftKey;
  if (event.key === 'Escape') editor.cancelled = true;
  else if (event.key !== 'Enter' || newline) return;
  event.preventDefault();
  input.blur();
}

/** Ends an open edit, else flushes; focus stays on the select it moves to (or keeps, on window blur). */
function onSectionFocusOut(event) {
  const sent = event.target === editor?.input && endEdit();
  if (!sent) flushRender(event.relatedTarget ?? document.activeElement); // a sent edit renders on its answer
}

function onTabbarClick(event) {
  const link = event.target.closest('a[data-tab]');
  if (!link || tableFromHash(link.hash) !== state.tab) return;
  event.preventDefault();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function onAnimationEnd(event) {
  if (event.animationName === 'flash') event.target.classList.remove('flash');
}

function setupSection(table) {
  const section = sections[table];
  const actionsHead = el('th', 'actions');
  actionsHead.setAttribute('aria-label', 'Actions');
  section.querySelector('thead tr').replaceChildren(...COLUMNS[table].map((column) => {
    const head = el('th');
    head.dataset.col = column;
    head.scope = 'col';
    const button = el('button', '', COLUMN_LABELS[column]);
    button.type = 'button';
    head.append(button);
    return head;
  }), actionsHead);
  const toggleCell = section.querySelector('tbody.done-toggle td');
  if (toggleCell) toggleCell.colSpan = spanOf(table);
  section.addEventListener('click', (event) => onSectionClick(event, table));
  section.addEventListener('change', onSectionChange);
  section.addEventListener('keydown', onSectionKeyDown);
  section.addEventListener('focusout', onSectionFocusOut);
}

async function start() {
  for (const table of TABS) setupSection(table);
  tabbar.addEventListener('click', onTabbarClick);
  main.addEventListener('animationend', onAnimationEnd);
  main.addEventListener('pointerdown', onPress);
  window.addEventListener('pointerup', onRelease);
  window.addEventListener('pointercancel', onRelease);
  window.addEventListener('hashchange', onHashChange);
  window.addEventListener('pagehide', sayBye);
  showTab(tableFromHash(location.hash));
  state.config = await loadConfig();
  poll();
}

start();
