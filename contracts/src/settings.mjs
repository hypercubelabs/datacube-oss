import { ref, str, en, arr, int, obj, id, time, bool, nullable } from './common.mjs';

// Workspace options (DAT-272). dateFormat/timeFormat 'locale' = format of the person's language (what the screens did before);
// tokensEnabled/tokenUsers: Personal Access Tokens and who can use them (groups; administrators always can);
// verboseAudit: The audit will also record each executed command (SQL and notebook cells), only the text digest.
const workspaceOptions = {
  label: nullable(ref('WorkspaceLabel')),
  dateFormat: en('locale', 'YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD/MM/YY', 'MM/DD/YY', 'YY/MM/DD'),
  timeFormat: en('locale', 'HH:mm', 'HH:mm:ss', 'HH:mm:ss.SSS'),
  defaultCatalog: { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' },
  tokensEnabled: bool,
  tokenUsers: { ...arr(id, 0, 100), uniqueItems: true },
  verboseAudit: bool,
  // DAT-248 (SET-14) "Restrict sharing": groups (not system) that do not share or change permissions when the person acts by the group
  // (owner of the item is group or Can Manage comes from group). Whoever has the right on their own keeps sharing. Rule applied in PUT /v1/permissions.
  restrictSharingGroups: { ...arr(id, 0, 100), uniqueItems: true },
  // DAT-248 (SET-09) "Workspace theme" (AI/BI): workspace dashboards theme; null = themeless (Datacube default). Absent color (null) = Auto.
  dashboardTheme: nullable(ref('WorkspaceDashboardTheme')),
  // DAT-272 (SET-26) "MLflow model registry email notifications": linked (default, as in reference), who records a new version of another
  // person's model makes the owner receive a e-mail, by the e-mail (SMTP) destination that the registered person can use. Off, no e-mail leaves.
  modelRegistryEmails: bool,
  mlAutologging: bool,
  // DAT-272 (SET-25) "Enable dashboard email subscriptions", as in the reference: Off, no one adds person (e-mail) as a subscriber to a
  // dashboard's schedule and the e-mail signatures that already exist are paused (returns with the same list when reconnected). Default: on.
  dashboardEmailSubscriptions: bool,
  // DAT-272 (SET-03) Settings › Workspace admin › Development, as in the reference: "Git URL allow list permission" (disabled = no restriction;
  // restrict_all = clone, pull, commit and push only for the list repositories; restrict_write = only commit and push; free clone
  // and pull) and "Git URL allow list" ( URL prefixes compared without case differences, no joker, no user or token). It goes for
  // Git folders and Git job code.
  gitUrlAllowlistPermission: en('disabled', 'restrict_all', 'restrict_write'),
  gitUrlAllowlist: { ...arr({ type: 'string', maxLength: 2048, pattern: '^https://[^\\s/@?#]+(/[^\\s@?#]*)?$' }, 0, 100), uniqueItems: true },
  // DAT-248 (E6-19, SET-07) Appearance › SQL › "Plotly", as in the reference: shows (default) or hides the Plotly toolbar in the Plotly graphics
  // of notebook outputs. plotly.js comes in the Datacube package itself.
  plotlyToolbar: bool,
  // DAT-248 (E6-20) Advanced › External integrations, as in the reference (connected by default): "Authentication to Ideas Portal" releases the
  // workspace idea portal (send, vote and track the state; off, screen and /v1/ideas routes refuse); "Authentication to Help Center"
  // shows the Help center entry (the Datacube documentation, installation configuration address).
  ideasPortal: bool,
  helpCenter: bool,
  enforceUnityGateway: bool,
  // DAT-248 (SET-28) Notifications › "Operational emails" › Add, as in the reference: e-mails that workspace warns at operational events. Up to 20, without
  // repeating (high and lowercase count as the same e-mail). Only saved for now: no system warning uses the list yet.
  operationalEmails: { ...arr({ type: 'string', format: 'email', maxLength: 254 }, 0, 20), uniqueItems: true },
};
const color = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };

export const settings = {
  ShortcutPreferences: obj({ search: str(32), commandPalette: str(32), run: str(32) }, ['search', 'commandPalette', 'run']),
  PreferencesRequest: obj({ theme: en('light', 'dark', 'system'), locale: str(32), timezone: str(64), dateFormat: en('locale', 'yyyy-MM-dd', 'dd/MM/yyyy', 'MM/dd/yyyy'), shortcuts: ref('ShortcutPreferences'), tessPanelView: en('docked', 'side'), tessApprovalMode: en('ask', 'auto'), tessReplyLanguage: en('auto', 'pt', 'en', 'es'), notifications: ref('NotificationPreferences') }, ['tessPanelView', 'tessApprovalMode', 'tessReplyLanguage', 'notifications']),
  // DAT-248 (SET-05) Settings › User › Notifications: e-mails that the person himself wants to receive. Only categories with real emitter enter: the
  // dashboard signature by e-mail (dashboard schedule) and the new version of a model that the person has. Without the key, it's worth the pattern.
  NotificationPreferences: obj({ dashboardSubscriptions: bool, modelVersions: bool }),
  QueryLimits: obj({ timeoutSeconds: int(1, 3600), maxRows: int(1, 1000000) }),
  CreationPermissions: obj({ folder: arr(id, 0, 100), query: arr(id, 0, 100), notebook: arr(id, 0, 100), pipeline: arr(id, 0, 100), app: arr(id, 0, 100), agent: arr(id, 0, 100), action: arr(id, 0, 100) }, ['folder', 'query', 'notebook', 'pipeline', 'app', 'agent', 'action']),
  // DAT-272 (SET): Settings › Workspace admin (copy of reference). Reading always brings all, with the default when never recorded;
  // in PUT, missing option stays as it is (old client does not delete what you do not know).
  WorkspaceDashboardTheme: obj({ canvasBackground: nullable(color), widgetBackground: nullable(color), widgetBorder: nullable(color), selection: nullable(color), fontColor: nullable(color), titleAlignment: en('left', 'center', 'right'), categoricalColors: arr(color, 0, 20) }),
  WorkspaceLabel: obj({ text: str(40), color: en('default', 'brown', 'coral', 'charcoal', 'indigo', 'lemon', 'lime', 'pink', 'purple', 'teal', 'turquoise') }),
  WorkspaceSettings: obj({ workspaceId: id, name: str(200), defaultTimezone: str(64), queryLimits: ref('QueryLimits'), trashRetentionDays: int(1, 3650), creationPermissions: ref('CreationPermissions'), ...workspaceOptions, revision: int(1), updatedAt: time }),
  WorkspaceSettingsRequest: obj({ name: str(200), defaultTimezone: str(64), queryLimits: ref('QueryLimits'), trashRetentionDays: int(1, 3650), creationPermissions: ref('CreationPermissions'), ...workspaceOptions }, Object.keys(workspaceOptions)),
  // What every workspace member reads in GET /v1/session (label, date and time formats, default catalog); the rest of the configuration remains only from the administrator.
  // DAT-248 (E6-19, E6-20): Also the Plotly bar and portals (Ideas Portal, Help Center), which every member needs for the screen.
  WorkspaceDefaults: obj({ label: nullable(ref('WorkspaceLabel')), dateFormat: workspaceOptions.dateFormat, timeFormat: workspaceOptions.timeFormat, defaultCatalog: workspaceOptions.defaultCatalog, dashboardTheme: workspaceOptions.dashboardTheme, plotlyToolbar: bool, ideasPortal: bool, helpCenter: bool }, ['dashboardTheme', 'plotlyToolbar', 'ideasPortal', 'helpCenter']),
  // Settings › Workspace admin › Advanced › Storage (DAT-272, SET-15): definitive deletion, with confirmation on screen and audit registration.
  // workspace_storage: Everything in the workspace bin (of all people) comes out for good, for the same purge from the trash.
  // revision_history (DAT-248, SET-16): permanently deletes the notebook version history of workspace saved before the timeframe chosen (24h =
  // "24 hours and older"...). The current version of each notebook never leaves.
  // cluster_logs (DAT-248, E6-20): "Permanently purge cluster logs" becomes the cleaning of workspace computing records: the workers who have already
  // left the pools (processes removed) and the pictures of finished execution metrics (perfil of each run). Nothing in use comes out.
  WorkspacePurgeRequest: obj({ target: en('workspace_storage', 'revision_history', 'cluster_logs'), timeframe: en('24h', '7d', '14d', '30d', '60d', '90d') }, ['timeframe']),
  WorkspacePurgeResult: obj({ target: en('workspace_storage', 'revision_history', 'cluster_logs'), purged: int(0) }),
  // Platform configuration (DAT-179 T7): Only the installation administrator. Secret never returns: only `secretConfigured`.
  PlatformConfigField: obj({ key: str(96), group: en('tess_model', 'decision_api', 'email', 'connector', 'help'), label: str(200), kind: en('text', 'url', 'number', 'email', 'secret'), apply: en('reload', 'restart'), envName: str(128), value: nullable(str(2048)), secretConfigured: bool, origin: nullable(en('env', 'admin')), locked: bool, version: int(0), updatedBy: nullable(str(128)), updatedAt: nullable(time), pendingApply: bool, pendingAction: nullable(en('reload', 'restart')) }),
  PlatformConfigPage: obj({ items: arr(ref('PlatformConfigField'), 0, 100) }),
  PlatformConfigSetRequest: obj({ value: str(4096), expectedVersion: int(0) }),
  PlatformConfigRevokeRequest: obj({ expectedVersion: int(0) }),
  PlatformConfigRollbackRequest: obj({ toVersion: int(1), expectedVersion: int(0) }),
  PlatformConfigHistoryItem: obj({ version: int(1), action: en('set', 'rotate', 'revoke', 'rollback', 'env_apply', 'env_release'), origin: en('env', 'admin'), actor: str(128), at: time, value: nullable(str(2048)), secretConfigured: bool }),
  PlatformConfigHistory: obj({ items: arr(ref('PlatformConfigHistoryItem'), 0, 100) }),
};
