import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { validateDraft, versionView } from '../../src/model.ts';
import type { TenantSession } from '@datacube/db';
import { validateState } from '../../src/workshop-model.ts';

const draft = () => ({ kind: 'analysis', title: 'Pedidos', widgets: [], cards: [{ id: 'graph', title: 'Relações', kind: 'graph', query: { startObjectId: 'order:1', maxHops: 2, maxNodes: 50 } }] });
test('document analysis preserves cards in DTO versioned and no results persist', () => {
  const body = validateDraft(draft(), 't', 'w');
  const doc = versionView({ tenantId: 't' } as TenantSession, 'w', { app_id: 'a', revision: 2, draft: body, published_version: 1 }, 'v1');
  assert.deepEqual(doc.cards, body.cards);
  assert.equal(doc.application.kind, 'analysis');
  assert.equal(doc.application.ref.version, 'v1');
  assert.throws(() => validateDraft({ ...draft(), cards: [{ ...draft().cards[0], result: [] }] }, 't', 'w'), Refusal);
  assert.throws(() => validateDraft({ ...draft(), cards: [draft().cards[0], draft().cards[0]] }, 't', 'w'), Refusal);
});

test('Workshop validates layout references, variable types and scope without arbitrary code', () => {
  const type = { tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'order', version: 'current' };
  const body = { kind: 'operational', title: 'Triagem', variables: [{ name: 'selected', kind: 'selection', objectType: type }],
    pages: [{ id: 'page', title: 'Página', sections: [{ id: 'section', title: 'Seção', widgets: ['property'] }] }],
    widgets: [{ id: 'property', title: 'Status', kind: 'property', query: { type }, property: 'status', selectionVariable: 'selected' }] };
  const valid = validateDraft(body, 't', 'w');
  const doc = versionView({ tenantId: 't' } as TenantSession, 'w', { app_id: 'a', revision: 1, draft: valid, published_version: 0 });
  assert.deepEqual(doc.pages, body.pages);
  assert.deepEqual(validateState(doc, { selected: { type: 'string', value: 'order:1' } }), { selected: { type: 'string', value: 'order:1' } });
  assert.throws(() => validateState(doc, { selected: { type: 'string', value: 'customer:1' } }), Refusal);
  assert.throws(() => validateState(doc, { arbitrary: { type: 'string', value: 'x' } }), Refusal);
  assert.throws(() => validateDraft({ ...body, variables: [{ name: 'selected', kind: 'selection', objectType: { ...type, tenantId: 'other' } }] }, 't', 'w'), Refusal);
  assert.throws(() => validateDraft({ ...body, pages: [{ ...body.pages[0], sections: [{ id: 's', title: 'S', widgets: ['missing'] }] }] }, 't', 'w'), Refusal);
  assert.throws(() => validateDraft({ ...body, widgets: [{ ...body.widgets[0], expression: 'eval(input)' }] }, 't', 'w'), Refusal);
});
