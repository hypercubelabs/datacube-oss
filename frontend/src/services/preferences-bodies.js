import {phrase, t} from '../core/i18n.js';
// Pure request builders for preferences and workspace settings, checked against the v1 schemas by the tests.
export const THEMES = [{value: 'system', label: phrase('Use system default settings')}, {value: 'dark', label: phrase('Prefer dark')}, {value: 'light', label: phrase('Prefer light')}];
export const DATE_FORMATS = [{value: 'locale', label: phrase('Browser default')}, {value: 'yyyy-MM-dd', label: 'YYYY-MM-DD'}, {value: 'dd/MM/yyyy', label: 'DD/MM/YYYY'}, {value: 'MM/dd/yyyy', label: 'MM/DD/YYYY'}];
export const LOCALES = [{value: 'en', label: phrase('English')}, {value: 'pt-BR', label: 'Português (Brasil)'}];
export const SHORTCUTS = [['search', phrase('Search'), 'Ctrl+P'], ['commandPalette', phrase('Command palette'), 'Ctrl+Shift+P'], ['run', phrase('Run'), 'Ctrl+Enter']];
const SHORTCUT_PATTERN = /^(?:(?:Ctrl|Control|Cmd|Command|Meta|Mod|Alt|Option|Shift)\+){0,4}(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Enter|Escape|Space|Tab|ArrowUp|ArrowDown|ArrowLeft|ArrowRight)$/i;

export const TESS_PANEL_VIEWS = ['docked', 'side'], TESS_APPROVAL_MODES = ['ask', 'auto'];
// Language in which Tess answers this person; auto = the language of the question. Separated from the language of the interface.
export const TESS_REPLY_LANGUAGES = ['auto', 'pt', 'en', 'es'];
// Settings › User › Notifications (SET-05): The person's own e-mails; only categories with real emitter on the server. Connected is default.
export const NOTIFICATION_CATEGORIES = ['dashboardSubscriptions', 'modelVersions'];
export const notificationsOf = current => Object.fromEntries(NOTIFICATION_CATEGORIES.map(key => [key, current?.notifications?.[key] !== false]));
export const zones = () => { try { return Intl.supportedValuesOf('timeZone'); } catch { return ['UTC']; } };
// The PUT needs the whole document: theme, locale, timezone, dateFormat and shortcuts with search, commandPalette and run.
export function preferencesBody(current, patch = {}) {
  const next = {...current, ...patch}, shortcuts = {};
  for (const [key, , fallback] of SHORTCUTS) {
    const value = String((patch.shortcuts ?? current.shortcuts ?? {})[key] ?? fallback).trim();
    if (!SHORTCUT_PATTERN.test(value)) throw new Error(phrase('Use a shortcut such as Ctrl+P: up to four modifiers and one key.'));
    shortcuts[key] = value;
  }
  if (!THEMES.some(item => item.value === next.theme)) throw new Error(phrase('Choose light, dark or system.'));
  if (!DATE_FORMATS.some(item => item.value === next.dateFormat)) throw new Error(phrase('Choose a supported date format.'));
  if (typeof next.locale !== 'string' || !next.locale.trim() || next.locale.length > 32) throw new Error(phrase('Choose a language.'));
  if (typeof next.timezone !== 'string' || !next.timezone.trim() || next.timezone.length > 64) throw new Error(phrase('Choose a time zone.'));
  if (next.tessPanelView !== undefined && !TESS_PANEL_VIEWS.includes(next.tessPanelView)) throw new Error(phrase('Choose Docked or Side.'));
  if (next.tessApprovalMode !== undefined && !TESS_APPROVAL_MODES.includes(next.tessApprovalMode)) throw new Error(phrase('Choose Ask first or Auto-approve.'));
  if (next.tessReplyLanguage !== undefined && !TESS_REPLY_LANGUAGES.includes(next.tessReplyLanguage)) throw new Error(phrase('Choose a Tess reply language.'));
  if (patch.notifications !== undefined && !NOTIFICATION_CATEGORIES.every(key => typeof patch.notifications[key] === 'boolean')) throw new Error(phrase('Choose On or Off for each email.'));
  const notifications = patch.notifications !== undefined || current.notifications !== undefined ? notificationsOf({notifications: patch.notifications ?? current.notifications}) : undefined;
  return {theme: next.theme, locale: next.locale, timezone: next.timezone, dateFormat: next.dateFormat, shortcuts, ...(next.tessPanelView ? {tessPanelView: next.tessPanelView} : {}), ...(next.tessApprovalMode ? {tessApprovalMode: next.tessApprovalMode} : {}), ...(next.tessReplyLanguage ? {tessReplyLanguage: next.tessReplyLanguage} : {}), ...(notifications ? {notifications} : {})};
}
// Workspace settings are for admins; the server answers 404 to everyone else.
export function workspaceSettingsBody(value) {
  const timeoutSeconds = Number(value.timeoutSeconds), maxRows = Number(value.maxRows), trashRetentionDays = Number(value.trashRetentionDays);
  const name = String(value.name ?? '').trim();
  if (!name || name.length > 200) throw new Error(phrase('Enter a workspace name of up to 200 characters.'));
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 3600) throw new Error(phrase('The query timeout is between 1 and 3600 seconds.'));
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 1000000) throw new Error(phrase('The row limit is between 1 and 1,000,000.'));
  if (!Number.isInteger(trashRetentionDays) || trashRetentionDays < 1 || trashRetentionDays > 3650) throw new Error(phrase('Trash retention is between 1 and 3650 days.'));
  if (!value.defaultTimezone || String(value.defaultTimezone).length > 64) throw new Error(phrase('Choose a default time zone.'));
  return {name, defaultTimezone: value.defaultTimezone, queryLimits: {timeoutSeconds, maxRows}, trashRetentionDays, creationPermissions: value.creationPermissions ?? {}, ...workspaceOptionsBody(value)};
}
// Settings › Workspace admin (DAT-272). Only those the screen knows go on the body; the missing one the server keeps.
export const WORKSPACE_DATE_FORMATS = ['locale', 'YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD/MM/YY', 'MM/DD/YY', 'YY/MM/DD'];
export const WORKSPACE_TIME_FORMATS = ['locale', 'HH:mm', 'HH:mm:ss', 'HH:mm:ss.SSS'];
export const LABEL_COLORS = ['default', 'brown', 'coral', 'charcoal', 'indigo', 'lemon', 'lime', 'pink', 'purple', 'teal', 'turquoise'];
export const GIT_URL_PERMISSIONS = ['disabled', 'restrict_all', 'restrict_write'];
const OPERATIONAL_EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const GIT_URL_PREFIX = /^https:\/\/[^\s/@?#]+(\/[^\s@?#]*)?$/;
// Purge revision history (SET-16): "24 hours and older" is the reference standard.
export const REVISION_TIMEFRAMES = ['24h', '7d', '14d', '30d', '60d', '90d'];
export function purgeBody(target, timeframe) {
  // cluster_logs (SET-17): the workspace computing logs (executions profiles and registration of the workers who left).
  if (target === 'workspace_storage' || target === 'cluster_logs') return {target};
  if (target === 'revision_history' && REVISION_TIMEFRAMES.includes(timeframe)) return {target, timeframe};
  throw new Error(phrase('Choose what to purge.'));
}
const CATALOG_NAME = /^[a-z0-9][a-z0-9_]{0,62}$/;
// Workspace theme (SET-09), as in the reference product AI/BI: colors of the canvas, widgets, font and selection, the visualization palette and the title
// alignment. An empty color keeps the default; the palette is up to 20 colors in #RRGGBB.
export const THEME_COLORS = ['canvasBackground', 'widgetBackground', 'widgetBorder', 'fontColor', 'selection'];
export const TITLE_ALIGNMENTS = ['left', 'center', 'right'];
const HEX = /^#[0-9a-fA-F]{6}$/;
export function dashboardThemeBody(draft) {
  const out = {};
  for (const field of THEME_COLORS) {
    const value = String(draft?.[field] ?? '').trim();
    if (value && !HEX.test(value)) throw new Error(t('settings.themeColorInvalid'));
    out[field] = value ? value.toUpperCase() : null;
  }
  if (!TITLE_ALIGNMENTS.includes(draft?.titleAlignment)) throw new Error(t('settings.themeAlignInvalid'));
  out.titleAlignment = draft.titleAlignment;
  const palette = (Array.isArray(draft.categoricalColors) ? draft.categoricalColors : String(draft.categoricalColors ?? '').split(/[\s,]+/)).map(value => String(value).trim()).filter(Boolean);
  if (palette.length > 20 || palette.some(value => !HEX.test(value))) throw new Error(t('settings.themePaletteInvalid'));
  out.categoricalColors = palette.map(value => value.toUpperCase());
  return out;
}
function workspaceOptionsBody(value) {
  const out = {};
  if (value.label !== undefined) {
    const text = String(value.label?.text ?? '').trim();
    if (value.label !== null && text && !LABEL_COLORS.includes(value.label.color)) throw new Error(phrase('Choose a label color.'));
    if (text.length > 40) throw new Error(phrase('Enter a label of up to 40 characters.'));
    out.label = value.label === null || !text ? null : {text, color: value.label.color};
  }
  if (value.dateFormat !== undefined) { if (!WORKSPACE_DATE_FORMATS.includes(value.dateFormat)) throw new Error(phrase('Choose a supported date format.')); out.dateFormat = value.dateFormat; }
  if (value.timeFormat !== undefined) { if (!WORKSPACE_TIME_FORMATS.includes(value.timeFormat)) throw new Error(phrase('Choose a supported time format.')); out.timeFormat = value.timeFormat; }
  if (value.defaultCatalog !== undefined) { const name = String(value.defaultCatalog).trim(); if (!CATALOG_NAME.test(name)) throw new Error(phrase('Enter a catalog name: lowercase letters, digits and underscores, up to 63 characters.')); out.defaultCatalog = name; }
  // Plotly (SET-07), Ideas Portal and Help Center (SET-19, DAT-248 E6-19/E6-20) are keys like the others.
  for (const key of ['tokensEnabled', 'verboseAudit', 'modelRegistryEmails', 'mlAutologging', 'dashboardEmailSubscriptions', 'plotlyToolbar', 'ideasPortal', 'helpCenter', 'enforceUnityGateway']) if (value[key] !== undefined) out[key] = value[key] === true;
  if (value.tokenUsers !== undefined) out.tokenUsers = [...new Set(value.tokenUsers)];
  // Development (DAT-272, SET-03): the rule and list of Git URL prefixes (https, no user or token, as in reference).
  if (value.gitUrlAllowlistPermission !== undefined) { if (!GIT_URL_PERMISSIONS.includes(value.gitUrlAllowlistPermission)) throw new Error(phrase('Choose a Git URL allow list permission.')); out.gitUrlAllowlistPermission = value.gitUrlAllowlistPermission; }
  if (value.gitUrlAllowlist !== undefined) {
    const list = [...new Set(value.gitUrlAllowlist.map(item => String(item).trim()).filter(Boolean))];
    if (list.length > 100) throw new Error(phrase('Enter up to 100 URL prefixes.'));
    const bad = list.find(item => item.length > 2048 || !GIT_URL_PREFIX.test(item));
    if (bad) throw new Error(`"${bad}" is not a valid URL prefix. Use https:// URLs without user names, tokens or query strings.`);
    out.gitUrlAllowlist = list;
  }
  if (value.operationalEmails !== undefined) {
    const list = [...new Set(value.operationalEmails.map(item => String(item).trim().toLowerCase()).filter(Boolean))];
    if (list.length > 20) throw new Error(phrase('Enter up to 20 operational emails.'));
    const bad = list.find(item => item.length > 254 || !OPERATIONAL_EMAIL.test(item));
    if (bad) throw new Error(phrase`"${bad}" is not a valid email address.`);
    out.operationalEmails = list;
  }
  if (value.dashboardTheme !== undefined) out.dashboardTheme = value.dashboardTheme === null ? null : dashboardThemeBody(value.dashboardTheme);
  if (value.restrictSharingGroups !== undefined) {
    const groups = [...new Set(value.restrictSharingGroups)];
    if (groups.some(group => group === 'users' || group === 'admin') || groups.length > 100) throw new Error(phrase('System groups cannot be restricted.'));
    out.restrictSharingGroups = groups;
  }
  return out;
}
