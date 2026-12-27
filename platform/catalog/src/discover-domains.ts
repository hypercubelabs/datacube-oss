// Manage Discover (DAT-248, GOV-03 through GOV-07). Domains are curated governed tags in dados.discover_domains.
// The domain name is the tag key. New tag creates one and Existing tag reuses one.
// Discover includes draft and published sections (Edit sections) and knowledge pages (Pages).
// All workspace members can read. Workspace admins and users granted Manage Discover through
// /v1/permissions/discover/page can write under the discover/page policy.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { DiscoverDomainItem, DiscoverDomainRequest, DiscoverKnowledgePage, DiscoverKnowledgePageRequest, DiscoverSettings, DiscoverSettingsRequest, RichTextDocument } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { workspaceActorExists, workspaceAdminIdentity } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decideAndAudit } from '@datacube/policy';
import type { DecideOptions, PermissionTarget } from '@datacube/policy';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from './idempotency.ts';
import { createGovernedTagsService } from './governed-tags.ts';
import { isSystemTagKey, reservedPrefix, tagKeyMessage, validTagKey } from './governed-tag-rules.ts';

type Ctx = { requestId: string };
type Ref = { kind: 'human' | 'group' | 'service'; id: string };
type Section = DiscoverSettings['draftSections'][number];
interface DomainRow {
  domain_id: string; name: string; tag_key: string; subtitle: string; description: string; description_doc: RichTextDocument | null; icon: string; color: string;
  technical_contacts: Ref[]; business_contacts: Ref[]; created_by: string; created_at: Date; updated_by: string; updated_at: Date; deleted_at: Date | null; revision: number;
}
interface PageRow {
  page_id: string; title: string; subtitle: string; content: string; content_doc: RichTextDocument | null; domain_id: string | null;
  created_by: string; created_at: Date; updated_by: string; updated_at: Date; deleted_at: Date | null; revision: number; state: 'DRAFT' | 'PUBLISHED'; published_at: Date | null;
}
interface SettingsRow { draft_sections: Section[]; published_sections: Section[]; revision: number; updated_at: Date }

/** Edit sections in the standard reference order. Browse by domain is mandatory. */
export const discoverSectionIds = ['localDomains', 'domains', 'certified', 'pages', 'popular', 'assets'] as const;
const defaultSections = (): Section[] => discoverSectionIds.map(id => ({ id, hidden: false }));
const invalid = (field = 'body', message?: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }], message ? { errorClass: 'catalog', message } : undefined);
const iso = (d: Date | null) => d ? new Date(d).toISOString() : null;
const at = (d: Date) => new Date(d).toISOString();

/** Discover's only policy feature: discover/page. No owner; who manages workspace manages (isItemAdmin). */
export async function discoverPermissionTarget(_s: TenantSession, ws: string, id: string): Promise<PermissionTarget | null> {
  return id === 'page' ? { id: 'page', workspaceId: ws, ownerSubjectId: null, ownerKind: null, resourceKind: 'discover', revision: 'current', columns: [] } : null;
}

/** Manage Discover: current workspace administrator or policy with write in discover/page. Delegation never manages. */
export async function canManageDiscover(s: TenantSession, i: ResolvedIdentity, policy: DecideOptions, ctx: Ctx): Promise<boolean> {
  if (i.delegate || i.principal.delegatedSubjectId || i.principal.tenantId !== s.tenantId) return false;
  if (await workspaceAdminIdentity(s, i, i.principal.workspaceId)) return true;
  const { decision } = await decideAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: 'discover', id: 'page', version: 'current' }, operation: 'write', purpose: i.principal.purpose }, ctx, policy);
  return decision.allow;
}

// Same limits as the rich Discover editor (frontend/src/ui/rich-text.js): up to 1000 nodes, depth 12, 30000 characters, raster
// image up to 512 KB and 1 MB in the document, link only http(s), color and source of closed lists. Never executable HTML.
const fonts = new Set(['sans-serif', 'Arial', 'Brush Script MT', 'Courier New', 'Georgia', 'Impact', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana', 'serif', 'monospace']);
const namedColors = new Set(['black', 'blue', 'brown', 'gray', 'green', 'grey', 'orange', 'pink', 'purple', 'red', 'white', 'yellow']);
const safeColor = (v: string) => /^#[a-f\d]{3,8}$/i.test(v) || namedColors.has(v.toLowerCase()) || (() => { const m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|0?\.\d+|1))?\s*\)$/i.exec(v); return !!m && m.slice(1, 4).every(c => Number(c) <= 255); })();
const httpLink = (v: string) => { try { return ['http:', 'https:'].includes(new URL(v).protocol); } catch { return false; } };
const signatures: Record<string, (b: Buffer) => boolean> = {
  'image/png': b => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/jpeg': b => b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255,
  'image/gif': b => b.length >= 6 && ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('latin1')),
  'image/webp': b => b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};
function imageBytes(src: string): number | null {
  if (/^https?:\/\//i.test(src)) return httpLink(src) ? 0 : null;
  const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,((?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?)$/i.exec(src);
  if (!m) return null;
  const bytes = Buffer.from(m[2]!, 'base64');
  return bytes.length <= 512 * 1024 && signatures[m[1]!.toLowerCase()]!(bytes) ? bytes.length : null;
}
export function checkRichDocument(value: unknown, field: string): RichTextDocument | null {
  if (value === null || value === undefined) return null;
  if (!isValid('RichTextDocument', value)) throw invalid(field);
  let nodes = 0, characters = 0, images = 0;
  const visit = (node: Record<string, unknown>, depth: number): void => {
    if (++nodes > 1000 || depth > 12) throw invalid(field);
    if (typeof node.text === 'string') { characters += node.text.length; if (characters > 30000) throw invalid(field); return; }
    const children = node.children as Array<Record<string, unknown>>, style = node.style as Record<string, unknown> | undefined;
    if (node.tag === 'img') {
      if (children.length || typeof node.src !== 'string' || typeof node.alt !== 'string' || node.href !== undefined || node.newTab !== undefined || style !== undefined) throw invalid(field);
      const bytes = imageBytes(node.src);
      if (bytes === null || (images += bytes) > 1024 * 1024 || (characters += node.alt.length) > 30000) throw invalid(field);
      return;
    }
    if (node.src !== undefined || node.alt !== undefined || node.tag !== 'a' && (node.href !== undefined || node.newTab !== undefined)) throw invalid(field);
    if (typeof node.href === 'string' && !httpLink(node.href)) throw invalid(field);
    if (style && (typeof style.color === 'string' && !safeColor(style.color) || typeof style.fontFamily === 'string' && !fonts.has(style.fontFamily))) throw invalid(field);
    for (const child of children) visit(child, depth + 1);
  };
  for (const child of (value as RichTextDocument).children) visit(child as Record<string, unknown>, 0);
  return value as RichTextDocument;
}

/** Pages not deleted by owner; the workspace quota continues at 1000. */
const ownerPageLimit = 100;

export function createDiscoverService(policy: DecideOptions) {
  const governedTags = createGovernedTagsService(policy);
  const audit = async (s: TenantSession, i: ResolvedIdentity, operation: string, kind: string, id: string, decision: 'allowed' | 'denied', payload: Record<string, unknown> = {}, ctx: Ctx) =>
    record(s, { principal: i.principal, operation, resource: { kind, id }, decision, policyVersion: await currentPolicyVersion(s, i.principal.workspaceId, policy.versionKey), requestId: ctx.requestId, payload });
  async function requireManage(s: TenantSession, i: ResolvedIdentity, operation: string, kind: string, id: string, ctx: Ctx) {
    if (await canManageDiscover(s, i, policy, ctx)) return;
    await audit(s, i, operation, kind, id, 'denied', {}, ctx);
    throw new Refusal(403, 'forbidden');
  }
  /** Owner or Manage Discover edits, publishes, unpublished and sends to Recycle Bin; draft of others without Management is 404, posted page of others is 403. */
  async function lockEditablePage(s: TenantSession, i: ResolvedIdentity, operation: string, id: string, expected: number, ctx: Ctx): Promise<PageRow> {
    const prior = await pageRow(s, i.principal.workspaceId, id, true), manage = await canManageDiscover(s, i, policy, ctx);
    if (!prior || prior.deleted_at || !pageVisible(prior, i, manage)) throw new Refusal(404, 'not_found');
    if (!manage && prior.created_by !== i.principal.subjectId) {
      await audit(s, i, operation, 'discover_page', id, 'denied', {}, ctx);
      throw new Refusal(403, 'forbidden');
    }
    if (prior.revision !== expected) throw new Refusal(409, 'revision_conflict');
    return prior;
  }
  async function names(s: TenantSession, ws: string, refs: Ref[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const people = refs.filter(r => r.kind !== 'group').map(r => r.id), groups = refs.filter(r => r.kind === 'group').map(r => r.id);
    if (people.length) for (const r of (await s.query<{ subject_id: string; email: string }>('SELECT subject_id,email FROM fundacao.local_accounts WHERE tenant_id=$1 AND subject_id=ANY($2::text[])', [s.tenantId, people])).rows) out.set('p/' + r.subject_id, r.email);
    if (groups.length) for (const r of (await s.query<{ group_id: string; name: string }>('SELECT group_id,name FROM fundacao.workspace_groups WHERE tenant_id=$1 AND workspace_id=$2 AND group_id=ANY($3::text[])', [s.tenantId, ws, groups])).rows) out.set('g/' + r.group_id, r.name);
    return out;
  }
  const principal = (map: Map<string, string>) => (r: Ref) => ({ kind: r.kind, id: r.id, displayName: map.get((r.kind === 'group' ? 'g/' : 'p/') + r.id) ?? r.id });
  async function domainViews(s: TenantSession, ws: string, rows: DomainRow[], canEdit: boolean): Promise<DiscoverDomainItem[]> {
    const map = await names(s, ws, rows.flatMap(r => [...r.technical_contacts, ...r.business_contacts])), p = principal(map);
    return rows.map(r => ({
      id: r.domain_id, name: r.name, tagKey: r.tag_key, subtitle: r.subtitle, description: r.description, descriptionDoc: r.description_doc, icon: r.icon, color: r.color,
      technicalContacts: r.technical_contacts.map(p), businessContacts: r.business_contacts.map(p), createdBy: r.created_by, createdAt: at(r.created_at),
      updatedBy: r.updated_by, updatedAt: at(r.updated_at), deletedAt: iso(r.deleted_at), revision: r.revision, canEdit,
    }));
  }
  // Draft: Only the owner and the one who manages Discover see (for the others is 404 and stays off the lists).
  const pageVisible = (r: PageRow, i: ResolvedIdentity, manage: boolean) => r.state === 'PUBLISHED' || manage || r.created_by === i.principal.subjectId;
  const pageView = (r: PageRow, canEdit: boolean): DiscoverKnowledgePage => ({
    id: r.page_id, title: r.title, subtitle: r.subtitle, content: r.content, contentDoc: r.content_doc, domainId: r.domain_id, createdBy: r.created_by, createdAt: at(r.created_at),
    updatedBy: r.updated_by, updatedAt: at(r.updated_at), deletedAt: iso(r.deleted_at), revision: r.revision, canEdit, state: r.state, publishedAt: iso(r.published_at),
  });
  const domainRow = async (s: TenantSession, ws: string, id: string, lock = false) =>
    (await s.query<DomainRow>(`SELECT * FROM dados.discover_domains WHERE tenant_id=$1 AND workspace_id=$2 AND domain_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws, id])).rows[0];
  const pageRow = async (s: TenantSession, ws: string, id: string, lock = false) =>
    (await s.query<PageRow>(`SELECT * FROM dados.discover_pages WHERE tenant_id=$1 AND workspace_id=$2 AND page_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws, id])).rows[0];
  async function contacts(s: TenantSession, ws: string, list: Ref[] | undefined, field: string): Promise<Ref[]> {
    const out: Ref[] = [], seen = new Set<string>();
    for (const r of list ?? []) {
      if (seen.has(r.kind + '/' + r.id)) continue;
      if (!await workspaceActorExists(s, ws, r.kind, r.id)) throw invalid(field);
      seen.add(r.kind + '/' + r.id); out.push({ kind: r.kind, id: r.id });
    }
    return out;
  }
  async function nameTaken(s: TenantSession, ws: string, name: string, except: string | null) {
    return (await s.query('SELECT 1 FROM dados.discover_domains WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND (lower(name)=lower($3) OR tag_key=$3) AND domain_id IS DISTINCT FROM $4 LIMIT 1', [s.tenantId, ws, name, except])).rows.length > 0;
  }
  const taken = () => new Refusal(409, 'revision_conflict', [], { errorClass: 'catalog', message: 'ALREADY_EXISTS: A domain with this name already exists.' });
  async function idempotent<T>(s: TenantSession, i: ResolvedIdentity, operation: string, key: string, input: unknown, work: () => Promise<T>): Promise<T> {
    assertIdempotencyKey(key);
    const hash = digest({ ws: i.principal.workspaceId, input });
    const receipt = await beginIdempotent<T>(s, i.principal.subjectId, operation, key, hash);
    if (receipt.replay) return receipt.replay;
    const result = await work();
    await finishIdempotent(s, i.principal.subjectId, operation, key, hash, result);
    return result;
  }
  function pageBody(raw: unknown): DiscoverKnowledgePageRequest {
    if (!isValid('DiscoverKnowledgePageRequest', raw)) throw invalid();
    const b = raw as DiscoverKnowledgePageRequest;
    if (!b.title.trim() || b.title !== b.title.trim()) throw invalid('title');
    checkRichDocument(b.contentDoc, 'contentDoc');
    return b;
  }
  async function pageDomain(s: TenantSession, ws: string, id: string | null | undefined): Promise<string | null> {
    if (!id) return null;
    const row = await domainRow(s, ws, id);
    if (!row || row.deleted_at) throw invalid('domainId');
    return id;
  }

  return {
    canManage: (s: TenantSession, i: ResolvedIdentity, ctx: Ctx) => canManageDiscover(s, i, policy, ctx),

    async listDomains(s: TenantSession, i: ResolvedIdentity, options: { includeDeleted?: boolean }, ctx: Ctx) {
      const ws = i.principal.workspaceId, manage = await canManageDiscover(s, i, policy, ctx);
      const rows = (await s.query<DomainRow>(`SELECT * FROM dados.discover_domains WHERE tenant_id=$1 AND workspace_id=$2 AND (deleted_at IS NULL OR $3) ORDER BY lower(name),domain_id LIMIT 1000`, [s.tenantId, ws, !!options.includeDeleted && manage])).rows;
      return { items: await domainViews(s, ws, rows, manage), canManage: manage };
    },
    async getDomain(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<DiscoverDomainItem> {
      const ws = i.principal.workspaceId, row = await domainRow(s, ws, id), manage = await canManageDiscover(s, i, policy, ctx);
      if (!row || row.deleted_at && !manage) throw new Refusal(404, 'not_found');
      return (await domainViews(s, ws, [row], manage))[0]!;
    },
    async createDomain(s: TenantSession, i: ResolvedIdentity, raw: unknown, key: string, ctx: Ctx): Promise<DiscoverDomainItem> {
      if (!isValid('DiscoverDomainRequest', raw)) throw invalid();
      const body = raw as DiscoverDomainRequest, ws = i.principal.workspaceId;
      await requireManage(s, i, 'discover.domain.create', 'discover', 'page', ctx);
      return idempotent(s, i, 'discover.domain.create', key, body, async () => {
        if (!validTagKey(body.name)) throw invalid('name', 'INVALID_PARAMETER_VALUE: ' + tagKeyMessage);
        checkRichDocument(body.descriptionDoc, 'descriptionDoc');
        await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`discover-domains\n${s.tenantId}\n${ws}`]);
        if (await nameTaken(s, ws, body.name, null)) throw taken();
        if ((await s.query<{ n: number }>('SELECT count(*)::int n FROM dados.discover_domains WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL', [s.tenantId, ws])).rows[0]!.n >= 1000) throw new Refusal(429, 'quota_exceeded');
        const technical = await contacts(s, ws, body.technicalContacts, 'technicalContacts'), business = await contacts(s, ws, body.businessContacts, 'businessContacts');
        if (body.source === 'new') {
          if (reservedPrefix.test(body.name) || isSystemTagKey(body.name)) throw invalid('name', 'INVALID_PARAMETER_VALUE: ' + tagKeyMessage);
          // New tag: Creates the governed tag with the domain name, with the permission to create tags from those who ask for (409 if it already exists).
          await governedTags.save(s, i, { key: body.name, ...(body.subtitle ? { description: body.subtitle.slice(0, 4096) } : {}) }, null, 'discover-tag-' + digest({ key, name: body.name }).slice(7, 40), ctx);
        } else if (!await governedTags.byKey(s, i, body.name, ctx)) throw invalid('name', 'INVALID_PARAMETER_VALUE: Choose an existing governed tag.');
        const id = 'dom-' + randomUUID();
        const row = (await s.query<DomainRow>(`INSERT INTO dados.discover_domains(tenant_id,workspace_id,domain_id,name,tag_key,subtitle,description,description_doc,icon,color,technical_contacts,business_contacts,created_by,updated_by)
          VALUES($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12) RETURNING *`, [s.tenantId, ws, id, body.name, body.subtitle ?? '', body.description ?? '', body.descriptionDoc ? JSON.stringify(body.descriptionDoc) : null,
          body.icon ?? '', body.color ?? '', JSON.stringify(technical), JSON.stringify(business), i.principal.subjectId])).rows[0]!;
        await audit(s, i, 'discover.domain.create', 'discover_domain', id, 'allowed', { name: body.name, source: body.source }, ctx);
        return (await domainViews(s, ws, [row], true))[0]!;
      });
    },
    async updateDomain(s: TenantSession, i: ResolvedIdentity, id: string, raw: unknown, expected: number, key: string, ctx: Ctx): Promise<DiscoverDomainItem> {
      if (!isValid('DiscoverDomainRequest', raw)) throw invalid();
      const body = raw as DiscoverDomainRequest, ws = i.principal.workspaceId;
      await requireManage(s, i, 'discover.domain.update', 'discover_domain', id, ctx);
      return idempotent(s, i, 'discover.domain.update', key, { id, body, expected }, async () => {
        const prior = await domainRow(s, ws, id, true);
        if (!prior || prior.deleted_at) throw new Refusal(404, 'not_found');
        if (prior.revision !== expected) throw new Refusal(409, 'revision_conflict');
        if (body.name !== prior.name) throw invalid('name', 'INVALID_PARAMETER_VALUE: The domain name is its tag key and cannot be changed.');
        checkRichDocument(body.descriptionDoc, 'descriptionDoc');
        const technical = await contacts(s, ws, body.technicalContacts, 'technicalContacts'), business = await contacts(s, ws, body.businessContacts, 'businessContacts');
        const row = (await s.query<DomainRow>(`UPDATE dados.discover_domains SET subtitle=$4,description=$5,description_doc=$6,icon=$7,color=$8,technical_contacts=$9,business_contacts=$10,updated_by=$11,updated_at=clock_timestamp(),revision=revision+1
          WHERE tenant_id=$1 AND workspace_id=$2 AND domain_id=$3 RETURNING *`, [s.tenantId, ws, id, body.subtitle ?? '', body.description ?? '', body.descriptionDoc ? JSON.stringify(body.descriptionDoc) : null,
          body.icon ?? '', body.color ?? '', JSON.stringify(technical), JSON.stringify(business), i.principal.subjectId])).rows[0]!;
        await audit(s, i, 'discover.domain.update', 'discover_domain', id, 'allowed', { revision: row.revision }, ctx);
        return (await domainViews(s, ws, [row], true))[0]!;
      });
    },
    /** Delete goes to Recycle Bin (Show deleted); the governed tag and tags on the assets stay. Restore back if the name is free. */
    async trashDomain(s: TenantSession, i: ResolvedIdentity, id: string, restore: boolean, expected: number, key: string, ctx: Ctx): Promise<DiscoverDomainItem> {
      const ws = i.principal.workspaceId, operation = restore ? 'discover.domain.restore' : 'discover.domain.trash';
      await requireManage(s, i, operation, 'discover_domain', id, ctx);
      return idempotent(s, i, operation, key, { id, expected }, async () => {
        await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`discover-domains\n${s.tenantId}\n${ws}`]);
        const prior = await domainRow(s, ws, id, true);
        if (!prior || !!prior.deleted_at === !restore) throw new Refusal(404, 'not_found');
        if (prior.revision !== expected) throw new Refusal(409, 'revision_conflict');
        if (restore && await nameTaken(s, ws, prior.name, id)) throw taken();
        const row = (await s.query<DomainRow>(`UPDATE dados.discover_domains SET deleted_at=${restore ? 'NULL' : 'clock_timestamp()'},updated_by=$4,updated_at=clock_timestamp(),revision=revision+1
          WHERE tenant_id=$1 AND workspace_id=$2 AND domain_id=$3 RETURNING *`, [s.tenantId, ws, id, i.principal.subjectId])).rows[0]!;
        await audit(s, i, operation, 'discover_domain', id, 'allowed', { revision: row.revision }, ctx);
        return (await domainViews(s, ws, [row], true))[0]!;
      });
    },

    async getSettings(s: TenantSession, i: ResolvedIdentity, ctx: Ctx): Promise<DiscoverSettings> {
      const row = (await s.query<SettingsRow>('SELECT draft_sections,published_sections,revision,updated_at FROM dados.discover_settings WHERE tenant_id=$1 AND workspace_id=$2', [s.tenantId, i.principal.workspaceId])).rows[0];
      return { draftSections: row?.draft_sections ?? defaultSections(), publishedSections: row?.published_sections ?? defaultSections(), revision: row?.revision ?? 0, updatedAt: iso(row?.updated_at ?? null), canManage: await canManageDiscover(s, i, policy, ctx) };
    },
    /** Save draft only saves the draft; Publisher saves the draft and publishes it. If-Match: current revision (0 no line). */
    async saveSettings(s: TenantSession, i: ResolvedIdentity, raw: unknown, expected: number, key: string, ctx: Ctx): Promise<DiscoverSettings> {
      if (!isValid('DiscoverSettingsRequest', raw)) throw invalid();
      const body = raw as DiscoverSettingsRequest, ws = i.principal.workspaceId, sections = body.draftSections.map(x => ({ id: x.id, hidden: x.hidden === true }));
      if (sections.length !== discoverSectionIds.length || new Set(sections.map(x => x.id)).size !== sections.length || sections.some(x => x.id === 'localDomains' && x.hidden)) throw invalid('draftSections');
      await requireManage(s, i, 'discover.settings.save', 'discover', 'page', ctx);
      return idempotent(s, i, 'discover.settings.save', key, { body, expected }, async () => {
        const prior = (await s.query<SettingsRow>('SELECT draft_sections,published_sections,revision,updated_at FROM dados.discover_settings WHERE tenant_id=$1 AND workspace_id=$2 FOR UPDATE', [s.tenantId, ws])).rows[0];
        if ((prior?.revision ?? 0) !== expected) throw new Refusal(409, 'revision_conflict');
        const published = body.publish ? sections : prior?.published_sections ?? defaultSections();
        const row = (await s.query<SettingsRow>(`INSERT INTO dados.discover_settings(tenant_id,workspace_id,draft_sections,published_sections,revision,updated_by) VALUES($1,$2,$3,$4,$5,$6)
          ON CONFLICT(tenant_id,workspace_id) DO UPDATE SET draft_sections=EXCLUDED.draft_sections,published_sections=EXCLUDED.published_sections,revision=EXCLUDED.revision,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()
          RETURNING draft_sections,published_sections,revision,updated_at`, [s.tenantId, ws, JSON.stringify(sections), JSON.stringify(published), expected + 1, i.principal.subjectId])).rows[0]!;
        await audit(s, i, 'discover.settings.save', 'discover', 'page', 'allowed', { revision: row.revision, publish: !!body.publish }, ctx);
        return { draftSections: row.draft_sections, publishedSections: row.published_sections, revision: row.revision, updatedAt: iso(row.updated_at), canManage: true };
      });
    },

    async listPages(s: TenantSession, i: ResolvedIdentity, options: { includeDeleted?: boolean; q?: string; domain?: string }, ctx: Ctx) {
      const ws = i.principal.workspaceId, manage = await canManageDiscover(s, i, policy, ctx), q = options.q?.trim().toLowerCase() ?? '';
      if (q.length > 256 || /[\u0000-\u001f\u007f]/.test(q)) throw invalid('q');
      const rows = (await s.query<PageRow>(`SELECT * FROM dados.discover_pages WHERE tenant_id=$1 AND workspace_id=$2 AND (deleted_at IS NULL OR $3) AND ($4::text IS NULL OR domain_id=$4)
          AND ($5='' OR strpos(lower(title),$5)>0 OR strpos(lower(subtitle),$5)>0 OR strpos(lower(content),$5)>0)
          AND (state='PUBLISHED' OR $6 OR created_by=$7) ORDER BY lower(title),page_id LIMIT 1000`,
        [s.tenantId, ws, !!options.includeDeleted && manage, options.domain ?? null, q, manage, i.principal.subjectId])).rows;
      return { items: rows.map(r => pageView(r, manage || r.created_by === i.principal.subjectId)), canManage: manage };
    },
    async getPage(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<DiscoverKnowledgePage> {
      const row = await pageRow(s, i.principal.workspaceId, id), manage = await canManageDiscover(s, i, policy, ctx);
      if (!row || row.deleted_at && !manage || !pageVisible(row, i, manage)) throw new Refusal(404, 'not_found');
      return pageView(row, manage || row.created_by === i.principal.subjectId);
    },
    async createPage(s: TenantSession, i: ResolvedIdentity, raw: unknown, key: string, ctx: Ctx): Promise<DiscoverKnowledgePage> {
      const body = pageBody(raw), ws = i.principal.workspaceId;
      // Any member of the workspace creates; the page is born in draft and the owner can publish it (state PUBLISHED in the body).
      return idempotent(s, i, 'discover.page.create', key, body, async () => {
        const domainId = await pageDomain(s, ws, body.domainId);
        if ((await s.query<{ n: number }>('SELECT count(*)::int n FROM dados.discover_pages WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL', [s.tenantId, ws])).rows[0]!.n >= 1000) throw new Refusal(429, 'quota_exceeded');
        // Limit by owner: a person does not exhaust the workspace quota (100 pages not deleted).
        if ((await s.query<{ n: number }>('SELECT count(*)::int n FROM dados.discover_pages WHERE tenant_id=$1 AND workspace_id=$2 AND created_by=$3 AND deleted_at IS NULL', [s.tenantId, ws, i.principal.subjectId])).rows[0]!.n >= ownerPageLimit) throw new Refusal(429, 'quota_exceeded');
        const id = 'page-' + randomUUID();
        const row = (await s.query<PageRow>(`INSERT INTO dados.discover_pages(tenant_id,workspace_id,page_id,title,subtitle,content,content_doc,domain_id,created_by,updated_by,state,published_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,CASE WHEN $10='PUBLISHED' THEN clock_timestamp() END) RETURNING *`,
          [s.tenantId, ws, id, body.title, body.subtitle ?? '', body.content ?? '', body.contentDoc ? JSON.stringify(body.contentDoc) : null, domainId, i.principal.subjectId, body.state ?? 'DRAFT'])).rows[0]!;
        await audit(s, i, 'discover.page.create', 'discover_page', id, 'allowed', { state: row.state }, ctx);
        return pageView(row, true);
      });
    },
    async updatePage(s: TenantSession, i: ResolvedIdentity, id: string, raw: unknown, expected: number, key: string, ctx: Ctx): Promise<DiscoverKnowledgePage> {
      const body = pageBody(raw), ws = i.principal.workspaceId;
      return idempotent(s, i, 'discover.page.update', key, { id, body, expected }, async () => {
        await lockEditablePage(s, i, 'discover.page.update', id, expected, ctx);
        const domainId = await pageDomain(s, ws, body.domainId);
        const row = (await s.query<PageRow>(`UPDATE dados.discover_pages SET title=$4,subtitle=$5,content=$6,content_doc=$7,domain_id=$8,updated_by=$9,updated_at=clock_timestamp(),revision=revision+1
          WHERE tenant_id=$1 AND workspace_id=$2 AND page_id=$3 RETURNING *`, [s.tenantId, ws, id, body.title, body.subtitle ?? '', body.content ?? '', body.contentDoc ? JSON.stringify(body.contentDoc) : null, domainId, i.principal.subjectId])).rows[0]!;
        await audit(s, i, 'discover.page.update', 'discover_page', id, 'allowed', { revision: row.revision }, ctx);
        return pageView(row, true);
      });
    },
    async trashPage(s: TenantSession, i: ResolvedIdentity, id: string, expected: number, key: string, ctx: Ctx): Promise<DiscoverKnowledgePage> {
      const ws = i.principal.workspaceId;
      return idempotent(s, i, 'discover.page.trash', key, { id, expected }, async () => {
        await lockEditablePage(s, i, 'discover.page.trash', id, expected, ctx);
        const row = (await s.query<PageRow>(`UPDATE dados.discover_pages SET deleted_at=clock_timestamp(),updated_by=$4,updated_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND page_id=$3 RETURNING *`,
          [s.tenantId, ws, id, i.principal.subjectId])).rows[0]!;
        await audit(s, i, 'discover.page.trash', 'discover_page', id, 'allowed', {}, ctx);
        return pageView(row, true);
      });
    },
    async setPageState(s: TenantSession, i: ResolvedIdentity, id: string, publish: boolean, expected: number, key: string, ctx: Ctx): Promise<DiscoverKnowledgePage> {
      const ws = i.principal.workspaceId, operation = publish ? 'discover.page.publish' : 'discover.page.unpublish';
      return idempotent(s, i, operation, key, { id, expected }, async () => {
        const prior = await lockEditablePage(s, i, operation, id, expected, ctx);
        if (prior.state === (publish ? 'PUBLISHED' : 'DRAFT')) return pageView(prior, true);
        const row = (await s.query<PageRow>(`UPDATE dados.discover_pages SET state=$4,published_at=CASE WHEN $4='PUBLISHED' THEN clock_timestamp() END,updated_by=$5,updated_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND page_id=$3 RETURNING *`,
          [s.tenantId, ws, id, publish ? 'PUBLISHED' : 'DRAFT', i.principal.subjectId])).rows[0]!;
        await audit(s, i, operation, 'discover_page', id, 'allowed', { revision: row.revision }, ctx);
        return pageView(row, true);
      });
    },
  };
}
