// DAT-248 (R5F, 11/11/2026 approved contract): Skills no schema, as in Datacube Catalog (catalogo.schema.nome).
// A skill is a SKILL.md text folder (YAML header with name and description) and support files. The content goes in the request itself (one
// step only). The skill text is instruction and never grants permission: whoever reads the skill remains limited to what they can already do.
import { arr, bool, id, int, nullable, obj, ref, str, time } from './common.mjs';

export const SKILL_MAX_FILES = 50;
export const SKILL_MAX_BYTES = 1024 * 1024;
const name = { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,62}$' };
const catalogName = { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' };
const comment = nullable(str(1024));
const sha = { type: 'string', pattern: '^[a-f0-9]{64}$' };
// Relative path, up to 6 levels, without ".." nor ".." as folder name.
const skillPath = { type: 'string', maxLength: 255, pattern: '^(?!\\.{1,2}(/|$))[A-Za-z0-9._@+-]+(/(?!\\.{1,2}(/|$))[A-Za-z0-9._@+-]+){0,5}$' };
const fileInput = obj({ path: skillPath, content: { type: 'string', maxLength: SKILL_MAX_BYTES } });
const files = arr(fileInput, 1, SKILL_MAX_FILES);

export const schemas = {
  SkillRequest: obj({ catalog: catalogName, schema: catalogName, name, comment, files }, ['comment']),
  SkillFilesRequest: obj({ files }),
  SkillCommentRequest: obj({ comment }),
  SkillFileInfo: obj({ path: skillPath, bytes: int(0, SKILL_MAX_BYTES), sha256: sha }),
  Skill: obj({ ref: ref('ResourceRef'), catalog: catalogName, schema: catalogName, name, fullName: str(191), bundleName: str(128), description: str(1024), comment,
    ownerSubjectId: id, createdBy: id, createdAt: time, updatedAt: time, revision: int(1), files: arr(ref('SkillFileInfo'), 1, SKILL_MAX_FILES), canWrite: bool, canManage: bool }),
  SkillPage: obj({ items: arr(ref('Skill'), 0, 200), nextCursor: nullable(str(2048)) }),
  SkillFileContent: obj({ path: skillPath, content: { type: 'string', maxLength: SKILL_MAX_BYTES }, bytes: int(0, SKILL_MAX_BYTES), sha256: sha }),
};

const r = (kind, value) => ({ tenantId: 'tenant-a', workspaceId: 'ws-1', kind, id: value, version: '1' });
const now = '2026-11-11T12:00:00Z';
const skill = { ref: r('skill', 'sk-1'), catalog: 'main', schema: 'agents', name: 'weekly-report', fullName: 'main.agents.weekly-report', bundleName: 'weekly-report',
  description: 'Monta o relatório semanal de vendas.', comment: null, ownerSubjectId: 'ana', createdBy: 'ana', createdAt: now, updatedAt: now, revision: 1,
  files: [{ path: 'SKILL.md', bytes: 98, sha256: 'a'.repeat(64) }], canWrite: true, canManage: true };
const skillMd = '---\nname: weekly-report\ndescription: Monta o relatório semanal de vendas.\n---\nUse a tabela main.sales.orders.\n';

export const examples = {
  SkillRequest: { catalog: 'main', schema: 'agents', name: 'weekly-report', comment: null, files: [{ path: 'SKILL.md', content: skillMd }] },
  SkillFilesRequest: { files: [{ path: 'SKILL.md', content: skillMd }] },
  SkillCommentRequest: { comment: 'Skill do time de vendas' },
  SkillFileInfo: skill.files[0], Skill: skill, SkillPage: { items: [skill], nextCursor: null },
  SkillFileContent: { path: 'SKILL.md', content: skillMd, bytes: 98, sha256: 'a'.repeat(64) },
};
export const rejected = [
  ...Object.entries(examples).map(([schema, data]) => ({ name: `${schema}: objeto fechado`, schema, data: { ...data, unexpected: true } })),
  { name: 'skill sem arquivos', schema: 'SkillRequest', data: { ...examples.SkillRequest, files: [] } },
  { name: 'skill com caminho que sobe a pasta', schema: 'SkillRequest', data: { ...examples.SkillRequest, files: [{ path: '../SKILL.md', content: 'x' }] } },
  { name: 'skill com caminho absoluto', schema: 'SkillRequest', data: { ...examples.SkillRequest, files: [{ path: '/SKILL.md', content: 'x' }] } },
  { name: 'skill com nome em maiúscula', schema: 'SkillRequest', data: { ...examples.SkillRequest, name: 'Weekly' } },
  { name: 'skill com mais de 50 arquivos', schema: 'SkillRequest', data: { ...examples.SkillRequest, files: Array.from({ length: SKILL_MAX_FILES + 1 }, (_, n) => ({ path: `a${n}.md`, content: 'x' })) } },
];
export const endpoints = [
  ['get', '/v1/skills', 'dados', 'SkillPage'], ['post', '/v1/skills', 'dados', 'Skill', 'SkillRequest'],
  ['get', '/v1/skills/{id}', 'dados', 'Skill'], ['patch', '/v1/skills/{id}', 'dados', 'Skill', 'SkillCommentRequest'], ['delete', '/v1/skills/{id}', 'dados', 'Skill'],
  ['get', '/v1/skills/{id}/files', 'dados', 'SkillFileContent'], ['put', '/v1/skills/{id}/files', 'dados', 'Skill', 'SkillFilesRequest'],
];
export function decorateOperation(method, path, operation) {
  if (!path.startsWith('/v1/skills')) return;
  const idem = { $ref: '#/components/parameters/IdempotencyKey' }, ifMatch = { $ref: '#/components/parameters/IfMatch' };
  if (path === '/v1/skills' && method === 'get') {
    operation.parameters.push({ name: 'catalog', in: 'query', schema: catalogName }, { name: 'schema', in: 'query', schema: catalogName }, { name: 'q', in: 'query', schema: str(128) },
      { name: 'owner', in: 'query', schema: { type: 'string', enum: ['me'] } }, { $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 100 } });
    operation.description = 'Lists the skills that a person can read (READ VOLUME, owner or MANAGE), with USE CATALOG and USE SCHEMA on the way. No catalog and schema, list of all schemas (gateway and Catalog Skills tabs). Anyone who cannot read does not see the skill or knows it exists.';
  }
  if (path === '/v1/skills' && method === 'post') { operation.parameters.push(idem); operation.description = 'Creates skill in schema (CREATE VOLUME in schema; the user group already has it in workspace.default). SKILL.md is mandatory, with name and description in the header; only UTF-8 text, up to 50 files and 1 MB in total. The text never goes on track or receipt.'; }
  if (path === '/v1/skills/{id}' && method === 'patch') { operation.parameters.push(idem, ifMatch); operation.description = 'Change the comment (owner or MANAGE), with If-Match of the review.'; }
  if (path === '/v1/skills/{id}/files' && method === 'put') { operation.parameters.push(idem, ifMatch); operation.description = 'Swap the entire package and create a new revision (WRITE VOLUME along with READ VOLUME), with If-Match from the review.'; }
  if (path === '/v1/skills/{id}/files' && method === 'get') { operation.parameters.push({ name: 'path', in: 'query', required: true, schema: skillPath }); operation.description = 'Returns text from a file of the current revision (READ VOLUME). No read answers 404.'; }
  if (method === 'delete') { operation.parameters.push(idem, ifMatch); operation.responses['204'] = { description: 'Deleted by the owner or by anyone who has MANAGE, with If-Match from the revision; the content is removed. No read answers 404.' }; delete operation.responses['200']; }
}
