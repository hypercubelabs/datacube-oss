const at = '2026-11-01T12:00:00.000Z';
const service = { connectorId: 'gmail', service: 'Gmail', status: 'connected', account: 'ana@exemplo.invalid', connectedAt: at };
const setting = { appLocked: false, appLockOrigin: null, appLockSince: null, connectorId: 'gmail', appId: 'google', title: 'Gmail', enabled: true, mode: 'read', appConfigured: true, clientId: 'cliente-sintetico.apps.exemplo.invalid', redirectUri: 'http://127.0.0.1:8470/v1/work-connections/gmail/callback', suggestedRedirectUri: 'http://127.0.0.1:8470/v1/work-connections/gmail/callback', scopes: ['openid'], domains: ['oauth2.googleapis.com'], version: 2, updatedBy: 'alice', updatedAt: at };
export const tessConnectorExamples = {
  TessConnectorService: service,
  TessConnectorList: { items: [service, { connectorId: 'slack', service: 'Slack', status: 'off', account: null, connectedAt: null }] },
  TessConnectorStart: { authorizationUrl: 'https://accounts.exemplo.invalid/auth?state=x' },
  TessConnection: { connectorId: 'github', connected: false },
  TessConnectorSetting: setting,
  TessConnectorSettingList: { items: [setting] },
  TessConnectorAppRequest: { clientId: 'cliente-sintetico', clientSecret: 'segredo-sintetico', redirectUri: 'http://127.0.0.1:8470/v1/work-connections/gmail/callback' },
  TessConnectorEnabledRequest: { enabled: true },
};
export const tessConnectorRejected = [
  ...Object.entries(tessConnectorExamples).map(([schema, data]) => ({ name: `${schema}: propriedade desconhecida`, schema, data: { ...data, untrusted: true } })),
  { name: 'TessConnectorService: estado inválido', schema: 'TessConnectorService', data: { ...service, status: 'maybe' } },
  { name: 'TessConnectorSetting: escrita ainda não existe', schema: 'TessConnectorSetting', data: { ...setting, mode: 'write' } },
  { name: 'TessConnectorAppRequest: sem segredo', schema: 'TessConnectorAppRequest', data: { clientId: 'x', redirectUri: 'http://127.0.0.1/cb' } },
];
