// DAT-131: ontology branches (owner Ontology). A branch guard drafts of object types, interfaces and Action types; the main one only changes in merge,
// which creates new versions by the owners of each feature. The main readings never refer to these drafts.
import { obj, ref, str, en, int, id, digest, time, nullable, arr, bool, dictionary } from './common.mjs';
const kind = en('object-type', 'interface', 'action-type');
const state = en('open', 'in_review', 'changes_requested', 'approved', 'merged', 'discarded');
const draft = { anyOf: [ref('ObjectTypeRequest'), ref('ObjectInterfaceRequest'), ref('RulesActionDefinitionRequest')] };
const fieldChange = obj({ path: str(300), before: nullable({ type: 'string', maxLength: 600 }), after: nullable({ type: 'string', maxLength: 600 }) });
export const ontologyBranches = {
  OntologyBranchRequest: obj({ name: str(80), description: { type: 'string', maxLength: 500 } }, ['description']),
  OntologyBranchSettingsRequest: obj({ autoApproveProposals: bool, expectedRevision: int(1) }),
  OntologyBranchDraft: draft,
  OntologyBranchChange: obj({
    resourceKind: kind, resourceId: id, change: en('create', 'update'),
    baseVersion: nullable(int(1)), headVersion: nullable(int(1)), conflict: bool,
    updatedBy: id, updatedAt: time, draftDigest: digest,
  }),
  OntologyBranch: obj({
    ref: ref('ResourceRef'), name: str(80), description: { type: 'string', maxLength: 500 }, state, revision: int(1),
    createdBy: id, createdAt: time, updatedAt: time,
    proposal: nullable(obj({ title: str(120), description: { type: 'string', maxLength: 2000 }, openedBy: id, openedAt: time })),
    approvals: arr(obj({ subjectId: id, decidedAt: time, automatic: bool }, ['automatic']), 0, 50),
    autoApproveProposals: bool, canManageAutoApproval: bool,
    closedBy: nullable(id), closedAt: nullable(time),
    changes: arr(ref('OntologyBranchChange'), 0, 100),
    conflictCount: int(0),
  }, ['autoApproveProposals', 'canManageAutoApproval']),
  OntologyBranchPage: obj({ items: arr(ref('OntologyBranch'), 0, 100), nextCursor: nullable(str(2048)) }),
  OntologyBranchResource: obj({
    resourceKind: kind, resourceId: id, headVersion: nullable(int(1)),
    change: nullable(ref('OntologyBranchChange')), draft: nullable(draft),
    view: nullable({ anyOf: [ref('ObjectTypeVersion'), ref('ObjectInterface'), ref('ActionDefinition')] }),
  }),
  OntologyBranchDiff: obj({
    ref: ref('ResourceRef'), state,
    resources: arr(obj({
      resourceKind: kind, resourceId: id, change: en('create', 'update'),
      baseVersion: nullable(int(1)), headVersion: nullable(int(1)), conflict: bool,
      fields: arr(fieldChange, 0, 400), mainChanges: arr(fieldChange, 0, 400),
      check: obj({ ok: bool, message: nullable(str(500)) }),
    }), 0, 100),
    mergeable: bool,
  }),
  OntologyBranchRebaseRequest: obj({ resolutions: arr(obj({ resourceKind: kind, resourceId: id, choice: en('keep-branch', 'take-main') }), 0, 100) }),
  OntologyBranchProposalRequest: obj({ title: str(120), description: { type: 'string', maxLength: 2000 } }, ['description']),
  OntologyBranchReviewRequest: obj({ decision: en('approve', 'request-changes'), message: { type: 'string', maxLength: 2000 } }, ['message']),
  OntologyBranchCommentRequest: obj({ message: str(2000), resourceKind: kind, resourceId: id }, ['resourceKind', 'resourceId']),
  OntologyBranchActivity: obj({
    id, kind: en('created', 'changed', 'reverted', 'rebased', 'proposal_opened', 'comment', 'approved', 'auto_approved', 'changes_requested', 'merged', 'merge_failed', 'discarded'),
    subjectId: id, message: { type: 'string', maxLength: 2000 }, resourceKind: nullable(kind), resourceId: nullable(id), createdAt: time,
  }),
  OntologyBranchActivityPage: obj({ items: arr(ref('OntologyBranchActivity'), 0, 100), nextCursor: nullable(str(2048)) }),
  OntologyBranchMergeReceipt: obj({
    ref: ref('ResourceRef'), mergedAt: time,
    versions: arr(obj({ resourceKind: kind, resourceId: id, version: int(1) }), 0, 100),
  }),
  OntologyBranchPreviewRequest: obj({ typeId: id, limit: int(1, 50) }, ['limit']),
  OntologyBranchPreview: obj({
    typeId: id, total: int(0), truncated: bool,
    columns: arr(obj({ name: id, owner: en('source', 'operational', 'derived') }), 0, 200),
    rows: arr(obj({ key: str(512), properties: dictionary(ref('TypedValue')) }), 0, 50),
    issues: arr(obj({ property: nullable(id), message: str(300) }), 0, 100),
  }),
};

// Suggest ontology with Tess: the request measures the tables chosen by the catalog (permits of those who ask), proves the links in the values and
// records the suggested types in a new branch, which follows the normal flow of proposal, approval and merge. The report only keeps numbers and column names:
// samples never get stored, and the sensitive column never leaves the server.
const tableName = { type: 'string', pattern: '^[A-Za-z0-9_][A-Za-z0-9_-]{0,254}$' };
const columnName = str(128);
const suggestionStep = en('read', 'measure', 'name', 'link', 'write');
const linkEnd = obj({ typeId: id, table: str(800), column: columnName });
export const ontologySuggestions = {
  OntologySuggestionRequest: obj({
    catalog: tableName, schema: tableName, tables: { ...arr(tableName, 1, 30), uniqueItems: true },
    sendSamples: bool, useSavedQueries: bool, branchName: str(80), groups: { ...arr(id, 0, 10), uniqueItems: true },
  }, ['groups']),
  OntologySuggestion: obj({
    id, state: en('running', 'ready', 'failed', 'canceled'), catalog: tableName, schema: tableName, tables: arr(tableName, 1, 30),
    branchName: str(80), branchId: nullable(id), createdBy: id, createdAt: time, updatedAt: time,
    steps: arr(obj({ key: suggestionStep, state: en('pending', 'running', 'done', 'failed', 'skipped'), detail: nullable(str(300)) }), 5, 5),
    counts: obj({ tables: int(0), columns: int(0), probes: int(0) }),
    result: nullable(obj({
      types: arr(obj({
        typeId: id, displayName: str(256), table: str(800), rows: int(0), key: columnName, keyDeclared: bool, titleProperty: columnName, properties: int(0),
        sensitiveColumns: arr(columnName, 0, 500), omittedColumns: arr(columnName, 0, 500),
      }), 0, 30),
      links: arr(obj({
        id, kind: en('many-to-one', 'one-to-one', 'many-to-many'), from: linkEnd, to: linkEnd, relationName: id,
        via: nullable(obj({ table: str(800), sourceColumn: columnName, targetColumn: columnName })),
        confidence: en('high', 'medium'),
        evidence: obj({ matched: int(0), childDistinct: int(0), matchedPct: { type: 'number', minimum: 0, maximum: 100 }, declared: bool, queries: int(0), nameScore: { type: 'number', minimum: 0, maximum: 1 } }),
        alternatives: arr(obj({ table: str(800), column: columnName, typeId: id, matchedPct: { type: 'number', minimum: 0, maximum: 100 } }), 0, 5), excluded: nullable(en('cycle')),
      }), 0, 200),
      skipped: arr(obj({ table: str(800), reason: en('empty', 'no_key', 'technical_name', 'unsupported_key_name', 'no_access', 'row_filter', 'too_wide', 'existing_type') }), 0, 30),
    })),
    error: nullable(obj({ code: str(64), message: str(500) })),
  }),
};
