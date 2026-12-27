// First configuration (src/services/onboarding.js): when it appears, what it suggests and e-mail in the format the API accepts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {STEPS, EMAIL_PORTS, isFresh, localeOf, timezoneOf, suggestedName, emailDraft, summary} from '../src/services/onboarding.js';
import {destinationBody} from '../src/services/notifications-bodies.js';
import {workspaceSettingsBody} from '../src/services/preferences-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => assert.ok(ajv.getSchema('datacube#/$defs/' + name)(body), JSON.stringify(ajv.getSchema('datacube#/$defs/' + name).errors));

// The pattern that GET /v1/workspace-settings returns when no one saved (platform/settings/src/service.ts).
const factory = {workspaceId: 'w1', name: 'w1', defaultTimezone: 'UTC', queryLimits: {timeoutSeconds: 300, maxRows: 10000}, trashRetentionDays: 30, creationPermissions: {}, revision: 1, updatedAt: new Date(0).toISOString()};

test('onboarding: appears only with factory workspace', () => {
  assert.equal(isFresh(factory), true);
  assert.equal(isFresh({...factory, revision: 2, updatedAt: '2026-11-01T10:00:00.000Z'}), false);
  assert.equal(isFresh({...factory, updatedAt: '2026-11-01T10:00:00.000Z'}), false);
  assert.equal(isFresh(null), false);
  assert.deepEqual(STEPS.map(step => step.id), ['workspace', 'tess', 'email', 'done']);
});

test('onboarding: workspace suggestions come from the browser and never from the identifier', () => {
  assert.equal(localeOf('pt-BR'), 'pt-BR');
  assert.equal(localeOf('pt'), 'pt-BR');
  assert.equal(localeOf('en-US'), 'en');
  assert.equal(localeOf(undefined), 'en');
  assert.equal(typeof timezoneOf(), 'string');
  assert.equal(suggestedName(factory), '');
  assert.equal(suggestedName({...factory, name: 'Fundação'}), 'Fundação');
  // Finishing without filling in saves factory settings, which is enough for step by step not to return.
  ok('WorkspaceSettingsRequest', workspaceSettingsBody({name: factory.name, defaultTimezone: 'America/Sao_Paulo', timeoutSeconds: 300, maxRows: 10000, trashRetentionDays: 30, creationPermissions: {}}));
});

test('onboarding: e-mail becomes a notification destination accepted by API', () => {
  const draft = emailDraft({host: ' smtp.example.com ', port: '465', username: 'datacube@example.com', password: 'x', from: 'datacube@example.com', recipients: ''}, 'admin@example.com');
  assert.equal(draft.recipients, 'admin@example.com');
  const body = destinationBody(draft);
  ok('NotificationDestinationCreate', body);
  assert.equal(body.config.host, 'smtp.example.com');
  assert.deepEqual(body.config.recipients, ['admin@example.com']);
  assert.deepEqual(EMAIL_PORTS, [465, 443]);
  assert.throws(() => destinationBody(emailDraft({host: 'smtp.example.com', port: 587, username: 'u', password: 'x', from: 'a@example.com'}, 'admin@example.com')), /465 or 443/);
});

test('onboarding: the summary tells what was left for later', () => {
  assert.deepEqual(summary({workspace: 'Fundação', tess: '', email: ''}).map(row => row.value), ['Fundação', 'Off for now', 'Not set']);
});
