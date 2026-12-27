// Focal check: MCP servers screen (DAT-206) builds the bodies of POST /v1/tess/mcp-servers and PUT .../tools/{tool}/review.
import test from 'node:test';
import assert from 'node:assert/strict';
import {serverBody, reviewBody, mcpError} from '../src/services/tess-mcp-api.js';

test('server body: name, https address and domains are required; the credential only goes with a service credential', () => {
  const form = {name: ' Tickets ', url: 'https://mcp.example.com/mcp', authKind: 'service_credential', domains: 'MCP.example.com, other.example.com', credential: ' s3cret '};
  assert.deepEqual(serverBody(form), {name: 'Tickets', url: 'https://mcp.example.com/mcp', authKind: 'service_credential', egressDomains: ['mcp.example.com', 'other.example.com'], credential: 's3cret'});
  assert.deepEqual(serverBody({...form, authKind: 'person_oauth'}), {name: 'Tickets', url: 'https://mcp.example.com/mcp', authKind: 'person_oauth', egressDomains: ['mcp.example.com', 'other.example.com']});
  assert.throws(() => serverBody({...form, name: ' '}));
  assert.throws(() => serverBody({...form, url: 'ftp://x'}));
  assert.throws(() => serverBody({...form, domains: ' '}));
  assert.throws(() => serverBody({...form, credential: ''}));
});

test('review body is tied to the digest the admin saw; writes always need approval', () => {
  const tool = {schemaDigest: 'sha256:' + 'a'.repeat(64)};
  const read = reviewBody(tool, {description: 'Finds a ticket', mode: 'read', risk: 'low', classification: 'internal', approvalRequired: false, enabled: true});
  assert.deepEqual(read, {digest: tool.schemaDigest, description: 'Finds a ticket', risk: 'low', mode: 'read', approvalRequired: false, classification: 'internal', enabled: true});
  assert.equal(reviewBody(tool, {description: 'Opens a ticket', mode: 'write', approvalRequired: false}).approvalRequired, true);
  assert.throws(() => reviewBody(tool, {description: ' '}));
  assert.equal(reviewBody(tool, {description: 'x', risk: 'critical', classification: 'secret'}).risk, 'low');
});

test('errors speak plainly', () => {
  assert.match(mcpError({status: 409}), /changed/);
  assert.match(mcpError({status: 403}), /admin/);
  assert.match(mcpError({status: 422}), /domains/);
});
