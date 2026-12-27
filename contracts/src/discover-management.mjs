// DAT-248 (GOV-03 to GOV-07): Discover editable domains, page published sections and knowledge pages (chip Pages), as in the
// reference (Manage Discover). A domain is a governed tag: the asset enters the domain when it receives the tag. Who creates,
// edits and publishes is the workspace administrator or who received Management Discover (PUT /v1/permissions/discover/page).
import { arr, bool, en, id, int, nullable, obj, ref, str, time } from './common.mjs';

const text = maxLength => ({ type: 'string', maxLength });
// Same set of the rich Discover editor (frontend/src/ui/rich-text.js): limited tree, never executable HTML.
const richTags = ['p', 'div', 'strong', 'em', 'u', 's', 'ul', 'ol', 'li', 'br', 'span', 'h1', 'h2', 'h3', 'h4', 'a', 'table', 'tbody', 'tr', 'th', 'td', 'blockquote', 'pre', 'code', 'img'];
const principalRef = obj({ kind: en('human', 'group', 'service'), id });
const sections = arr(ref('DiscoverSection'), 1, 6);

export const schemas = {
  RichTextStyle: obj({ color: str(64), fontSize: { type: 'number', minimum: 8, maximum: 72 }, fontFamily: str(64), textAlign: en('left', 'center', 'right', 'justify') }, ['color', 'fontSize', 'fontFamily', 'textAlign']),
  RichTextNode: { oneOf: [
    obj({ text: text(30000) }),
    obj({ tag: en(...richTags), children: arr(ref('RichTextNode'), 0, 1000), style: ref('RichTextStyle'), href: str(2048), newTab: bool, src: str(1400000), alt: text(500) }, ['style', 'href', 'newTab', 'src', 'alt']),
  ] },
  RichTextDocument: obj({ version: { const: 1 }, children: arr(ref('RichTextNode'), 0, 1000) }),
  DiscoverPrincipal: obj({ kind: en('human', 'group', 'service'), id, displayName: str(254) }),
  DiscoverDomainItem: obj({
    id, name: str(255), tagKey: str(256), subtitle: text(1000), description: text(30000), descriptionDoc: nullable(ref('RichTextDocument')),
    icon: text(64), color: text(32), technicalContacts: arr(ref('DiscoverPrincipal'), 0, 50), businessContacts: arr(ref('DiscoverPrincipal'), 0, 50),
    createdBy: id, createdAt: time, updatedBy: id, updatedAt: time, deletedAt: nullable(time), revision: int(1), canEdit: bool,
  }),
  // Domain name: The name is the key to the governed tag. source new creates the tag; existing uses a governed tag that already exists.
  // In editing the name and origin do not change (the key to a governed tag is fixed).
  DiscoverDomainRequest: obj({
    name: str(255), source: en('new', 'existing'), subtitle: text(1000), description: text(30000), descriptionDoc: nullable(ref('RichTextDocument')),
    icon: text(64), color: text(32), technicalContacts: arr(principalRef, 0, 50), businessContacts: arr(principalRef, 0, 50),
  }, ['subtitle', 'description', 'descriptionDoc', 'icon', 'color', 'technicalContacts', 'businessContacts']),
  DiscoverDomainPage: obj({ items: arr(ref('DiscoverDomainItem'), 0, 1000), canManage: bool }),
  // Edit sections of the reference, in the standard order: Browse by domain (required), Domains suggested by Tess, Certified, Pages, Popular and Suggested claims.
  DiscoverSection: obj({ id: en('localDomains', 'domains', 'certified', 'pages', 'popular', 'assets'), hidden: bool }, ['hidden']),
  DiscoverSettings: obj({ draftSections: sections, publishedSections: sections, revision: int(0), updatedAt: nullable(time), canManage: bool }),
  // Save draft only records the draft; Publisher records the draft and publishes it.
  DiscoverSettingsRequest: obj({ draftSections: sections, publish: bool }, ['publish']),
  // Discover knowledge page (KNOWLEDGE_PAGE, Pages filter) with title, subtitle, rich text and an optional domain.
  DiscoverKnowledgePage: obj({
    id, title: str(255), subtitle: text(1000), content: text(30000), contentDoc: nullable(ref('RichTextDocument')), domainId: nullable(id),
    createdBy: id, createdAt: time, updatedBy: id, updatedAt: time, deletedAt: nullable(time), revision: int(1), canEdit: bool,
    state: en('DRAFT', 'PUBLISHED'), publishedAt: nullable(time),
  }),
  // Without state the page is born in draft; state PUBLISHED in the public creation at once (owner can publish its own).
  DiscoverKnowledgePageRequest: obj({ title: str(255), subtitle: text(1000), content: text(30000), contentDoc: nullable(ref('RichTextDocument')), domainId: nullable(id), state: en('DRAFT', 'PUBLISHED') }, ['subtitle', 'content', 'contentDoc', 'domainId', 'state']),
  DiscoverKnowledgePagePage: obj({ items: arr(ref('DiscoverKnowledgePage'), 0, 1000), canManage: bool }),
};

const t = '2026-11-02T00:00:00.000Z';
const domain = { id: 'dom-1', name: 'Finance', tagKey: 'Finance', subtitle: 'Receitas e despesas', description: 'Orçamento e contas.', descriptionDoc: { version: 1, children: [{ tag: 'p', children: [{ text: 'Orçamento e contas.' }] }] }, icon: '', color: 'textSecondary', technicalContacts: [{ kind: 'human', id: 'ana', displayName: 'ana@example.invalid' }], businessContacts: [], createdBy: 'ana', createdAt: t, updatedBy: 'ana', updatedAt: t, deletedAt: null, revision: 1, canEdit: true };
const page = { id: 'page-1', title: 'Como achar dados de vendas', subtitle: '', content: 'Comece pelo domínio Sales.', contentDoc: null, domainId: 'dom-1', createdBy: 'ana', createdAt: t, updatedBy: 'ana', updatedAt: t, deletedAt: null, revision: 1, canEdit: true, state: 'PUBLISHED', publishedAt: t };
const layout = [{ id: 'localDomains' }, { id: 'assets', hidden: false }];
export const examples = {
  RichTextStyle: { textAlign: 'center' }, RichTextNode: { text: 'Olá' }, RichTextDocument: domain.descriptionDoc,
  DiscoverPrincipal: domain.technicalContacts[0], DiscoverDomainItem: domain,
  DiscoverDomainRequest: { name: 'Finance', source: 'new', subtitle: 'Receitas e despesas', technicalContacts: [{ kind: 'human', id: 'ana' }] },
  DiscoverDomainPage: { items: [domain], canManage: true }, DiscoverSection: { id: 'assets', hidden: true },
  DiscoverSettings: { draftSections: layout, publishedSections: layout, revision: 1, updatedAt: t, canManage: true },
  DiscoverSettingsRequest: { draftSections: layout, publish: true },
  DiscoverKnowledgePage: page, DiscoverKnowledgePageRequest: { title: page.title, content: page.content, domainId: 'dom-1' }, DiscoverKnowledgePagePage: { items: [page], canManage: false },
};
export const rejected = [
  ...Object.keys(schemas).filter(schema => schemas[schema].required?.length).map(schema => ({ schema, name: schema + ': obrigatório', data: {} })),
  { schema: 'RichTextStyle', name: 'fonte grande demais', data: { fontSize: 100 } },
  { schema: 'DiscoverDomainRequest', name: 'origem desconhecida', data: { name: 'Finance', source: 'guess' } },
  { schema: 'RichTextNode', name: 'tag de script', data: { tag: 'script', children: [] } },
  { schema: 'DiscoverSection', name: 'seção desconhecida', data: { id: 'genie' } },
];

const g = 'dados';
export const endpoints = [
  ['get', '/v1/discover/domains', g, 'DiscoverDomainPage'],
  ['post', '/v1/discover/domains', g, 'DiscoverDomainItem', 'DiscoverDomainRequest'],
  ['get', '/v1/discover/domains/{id}', g, 'DiscoverDomainItem'],
  ['put', '/v1/discover/domains/{id}', g, 'DiscoverDomainItem', 'DiscoverDomainRequest'],
  ['post', '/v1/discover/domains/{id}/trash', g, 'DiscoverDomainItem'],
  ['post', '/v1/discover/domains/{id}/restore', g, 'DiscoverDomainItem'],
  ['get', '/v1/discover/settings', g, 'DiscoverSettings'],
  ['put', '/v1/discover/settings', g, 'DiscoverSettings', 'DiscoverSettingsRequest'],
  ['get', '/v1/discover/pages', g, 'DiscoverKnowledgePagePage'],
  ['post', '/v1/discover/pages', g, 'DiscoverKnowledgePage', 'DiscoverKnowledgePageRequest'],
  ['get', '/v1/discover/pages/{id}', g, 'DiscoverKnowledgePage'],
  ['put', '/v1/discover/pages/{id}', g, 'DiscoverKnowledgePage', 'DiscoverKnowledgePageRequest'],
  ['post', '/v1/discover/pages/{id}/trash', g, 'DiscoverKnowledgePage'],
  ['post', '/v1/discover/pages/{id}/publish', g, 'DiscoverKnowledgePage'],
  ['post', '/v1/discover/pages/{id}/unpublish', g, 'DiscoverKnowledgePage'],
];
export function decorateOperation(method, path, op) {
  if (!path.startsWith('/v1/discover/')) return;
  if (method === 'get' && ['/v1/discover/domains', '/v1/discover/pages'].includes(path)) op.parameters.push({ name: 'includeDeleted', in: 'query', schema: bool, description: 'Also those in the Deleted Show. Only those who manage Discover receive them.' });
  if (method === 'get' && path === '/v1/discover/pages') op.parameters.push({ name: 'q', in: 'query', schema: { type: 'string', maxLength: 256 }, description: 'Text in the title, subtitle or body.' }, { name: 'domain', in: 'query', schema: id, description: 'Just the pages of this domain.' });
  if (method === 'put') for (const name of ['IdempotencyKey', 'IfMatch']) if (!op.parameters.some(p => p.$ref?.endsWith('/' + name))) op.parameters.push({ $ref: '#/components/parameters/' + name });
}
