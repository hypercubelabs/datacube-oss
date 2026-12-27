// Legible names for new items (DAT-248). The server saves the identifier as a name when creating a query;
// the screen renames the new item soon after, without touching the id or route. Existing items are not renamed.
import {phrase} from './i18n.js';
const p2 = n => String(n).padStart(2, '0');
const day = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
/** "New query 2026-11-05 06:10", as the reference; with seconds=true adds the seconds (unmatch). */
export function defaultQueryName(date = new Date(), seconds = false) {
  return phrase`New query ${day(date)} ${p2(date.getHours())}:${p2(date.getMinutes())}${seconds ? ':' + p2(date.getSeconds()) : ''}`;
}
/** Try each name in the order until one is accepted (repeat name in the same folder is refused); return the accepted or null. */
export async function renameFirstFree(rename, names) {
  for (const name of names) { try { return await rename(name) ?? name; } catch { /* try next; id continues as name */ } }
  return null;
}
