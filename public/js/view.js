export const TABS = ['now', 'stories', 'projects'];

export const COLUMNS = {
  now: ['focus', 'ref', 'title', 'home', 'status', 'nextStep', 'updated'],
  stories: ['ref', 'title', 'status', 'focus', 'nextStep', 'links', 'notes', 'updated'],
  projects: ['title', 'status', 'focus', 'nextStep', 'links', 'notes', 'updated'],
};

const DAY_MS = 86400000;
const URL_PATTERN = /https?:\/\/[^\s<>"]+/g;
const TRAILING = /[.,;:!?)\]}'"]+$/;

/** Maps a location hash to a tab; unknown gives 'now'. */
export function tableFromHash(hash) {
  const name = String(hash ?? '').replace(/^#/, '');
  return TABS.includes(name) ? name : 'now';
}

/** Splits text into plain and URL parts; trailing punctuation stays text. */
export function linkParts(text) {
  const parts = [];
  let plain = '';
  let last = 0;
  for (const match of String(text ?? '').matchAll(URL_PATTERN)) {
    const trimmed = match[0].replace(TRAILING, '');
    plain += text.slice(last, match.index);
    if (trimmed) {
      if (plain) parts.push({ text: plain });
      parts.push({ url: trimmed });
      plain = match[0].slice(trimmed.length);
    } else {
      plain += match[0];
    }
    last = match.index + match[0].length;
  }
  plain += String(text ?? '').slice(last);
  if (plain) parts.push({ text: plain });
  return parts;
}

/** True when not done and updated more than staleDays ago. */
export function isStale(item, nowMs, staleDays) {
  const time = Date.parse(item.updated);
  if (item.status === 'done' || Number.isNaN(time)) return false;
  return nowMs - time > staleDays * DAY_MS;
}

/** Local 'YYYY-MM-DD HH:mm'; unparseable input is returned as is. */
export function formatUpdated(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n) => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Label for an item's home table. */
export function homeLabel(table) {
  return table === 'stories' ? 'Story' : 'Project';
}
