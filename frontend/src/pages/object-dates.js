// Same time in the order, decisions, comments and object history.
import {formatDate} from '../core/i18n.js';
import {userPreferences} from '../core/theme.js';

export function dateTimeText(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '—';
  const prefs = userPreferences(), options = {dateStyle: 'medium', timeStyle: 'short'};
  // Before first saving preference, follow the browser spindle, like other screens.
  if (prefs?.revision > 1 && prefs.timezone) {
    try { return formatDate(iso, {...options, timeZone: prefs.timezone}); } catch { /* unavailable zone in browser */ }
  }
  return formatDate(iso, options);
}
