import test from 'node:test';
import assert from 'node:assert/strict';

import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/tess/customizations?tab=mcp'});
const answers = new Map();
globalThis.fetch = async path => {
  const hit = answers.get(String(path));
  if (!hit) return {ok: false, status: 404, json: async () => ({}), headers: new Map()};
  return {ok: hit.status < 400, status: hit.status, json: async () => hit.body, headers: new Map()};
};
const set = (path, body, status = 200) => answers.set(path, {body, status});

const base = new URL('../src/', import.meta.url).href;
const mcp = await import(base + 'pages/genie-one-mcp.js');
const conn = await import(base + 'pages/genie-one-connectors.js');
const server = {serverId: 'mcp1', name: 'Tickets', url: 'https://mcp.example.com/mcp', authKind: 'service_credential', egressDomains: ['mcp.example.com'], state: 'active', lastSyncAt: null, lastSyncStatus: 'never', lastSyncError: null, credentialConfigured: true, tools: {total: 0, pendingReview: 0, reviewed: 0, enabled: 0, schemaChanged: 0}, version: 1, updatedBy: 'ana', updatedAt: '2026-11-01T12:00:00.000Z'};
const subnav = '<nav></nav>';

test('MCP servers: empty list reaches ready and shows the empty state with the Add server button for an admin', async () => {
  set('/v1/tess/mcp-servers', {items: [], canRegister: true}); set('/v1/tess/mcp-calls', {items: []});
  await mcp.mcpLoad();
  assert.equal(mcp.mcpState.status, 'ready');
  const html = mcp.mcpPage(subnav);
  assert.match(html, /No MCP servers yet/);
  assert.match(html, /data-a="mcpFormToggle"/);
  assert.doesNotMatch(html, /one-skeleton/);
});

test('MCP servers: one server renders its card; a member (403) sees only their own requests', async () => {
  set('/v1/tess/mcp-servers', {items: [server], canRegister: true});
  await mcp.mcpLoad();
  assert.equal(mcp.mcpState.status, 'ready');
  assert.match(mcp.mcpPage(subnav), /Tickets/);
  set('/v1/tess/mcp-servers', {code: 'forbidden'}, 403);
  await mcp.mcpLoad();
  assert.equal(mcp.mcpState.admin, false);
  assert.match(mcp.mcpPage(subnav), /Only a workspace admin/);
});

test('Connectors: the server list drives the buttons (connected, expired, off) and the admin panel', async () => {
  set('/v1/tess/connectors', {items: [
    {connectorId: 'gmail', service: 'Gmail', status: 'connected', account: 'ana@example.com', connectedAt: null},
    {connectorId: 'gmail', service: 'Google Calendar', status: 'expired', account: 'ana@example.com', connectedAt: null},
    {connectorId: 'github', service: 'GitHub', status: 'off', account: null, connectedAt: null},
    {connectorId: 'slack', service: 'Slack', status: 'off', account: null, connectedAt: null}]});
  set('/v1/tess/connector-settings', {items: [{connectorId: 'gmail', appId: 'google', title: 'Gmail', enabled: true, mode: 'read', appConfigured: true, clientId: 'cid', redirectUri: null, suggestedRedirectUri: 'http://127.0.0.1:8470/v1/work-connections/google/callback', scopes: ['openid'], domains: ['oauth2.googleapis.com'], version: 1, updatedBy: 'ana', updatedAt: null}]});
  await conn.connectorsLoad();
  assert.equal(conn.connState.status, 'ready');
  const html = conn.connectorsPage(subnav, {pages: {}, status: 'ready'});
  assert.match(html, /Connected as ana@example.com/);
  assert.match(html, /Reconnect/);
  assert.match(html, /Not turned on/);
  assert.match(html, /Workspace admin/);
  assert.doesNotMatch(html, /one-skeleton/);
});

test('Connectors: a member (no settings access) still sees the list, without the admin panel', async () => {
  set('/v1/tess/connectors', {items: [{connectorId: 'gmail', service: 'Gmail', status: 'available', account: null, connectedAt: null}]});
  set('/v1/tess/connector-settings', {code: 'forbidden'}, 403);
  await conn.connectorsLoad();
  const html = conn.connectorsPage(subnav, {pages: {}, status: 'ready'});
  assert.equal(conn.connState.admin, false);
  assert.match(html, />Connect</);
  assert.doesNotMatch(html, /Workspace admin/);
});
