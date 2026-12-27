// JSON Schema 2020-12. Objects closed; arbitrary content only in typed values.
export const ref = name => ({ $ref: `#/$defs/${name}` });
export const str = (maxLength = 256) => ({ type: 'string', minLength: 1, maxLength });
export const en = (...values) => ({ type: 'string', enum: values });
export const arr = (items, minItems = 0, maxItems = 1000) => ({ type: 'array', items, minItems, maxItems });
export const int = (minimum = 0, maximum = 2147483647) => ({ type: 'integer', minimum, maximum });
export const bool = { type: 'boolean' };
export const literal = value => ({ const: value });
export const obj = (properties, optional = []) => ({ type: 'object', properties, required: Object.keys(properties).filter(k => !optional.includes(k)), additionalProperties: false });
export const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' };
export const digest = { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' };
export const time = { type: 'string', format: 'date-time', pattern: 'Z$' };
export const double = { type: 'string', pattern: '^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$', maxLength: 32, description: 'IEEE 754 floating point of 64 bits as text: the short and exact decimal representation of the float (repr: 1.5, 0.1, 1e+20, 1.5e-07, -0.0). NaN and Infinity do not exist in the contract: they have seen null.' };
export const decimal = { type: 'string', pattern: '^-?(0|[1-9][0-9]*)(\\.[0-9]+)?$', maxLength: 128 };
export const uri = { type: 'string', format: 'uri', maxLength: 2048 };
export const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
export const dictionary = values => ({ type: 'object', maxProperties: 200, additionalProperties: values });
export const when = (field, values, then) => ({ if: { properties: { [field]: { enum: values } }, required: [field] }, then });
export const resource = (properties, optional = []) => obj({ ref: ref('ResourceRef'), ...properties }, optional);
export const assetTags = { ...arr(str(256), 0, 50), uniqueItems: true };
export const listMetadata = { ownerSubjectId: id, ownerDisplay: nullable(str()), updatedAt: time, tags: assetTags, favorite: bool, tagsRevision: int(1) };
export const common = {
  ResourceRef: obj({ tenantId: id, workspaceId: id, kind: id, id, version: id }),
  SecretRef: obj({ provider: id, id, revision: id }),
  SnapshotRef: obj({ resource: ref('ResourceRef'), snapshotId: id, digest }),
  Principal: obj({ tenantId: id, workspaceId: id, subjectId: id, subjectKind: en('human', 'service'), delegatedSubjectId: id, groups: arr(id), purpose: str(200), sessionExpiresAt: time }, ['delegatedSubjectId']),
  Correlation: obj({ requestId: id, traceId: id, runId: id, attemptId: id }, ['runId', 'attemptId']),
  Retention: obj({ class: en('operational', 'snapshot', 'result', 'document', 'embedding', 'trace', 'log', 'audit', 'backup'), retainUntil: time, legalHold: bool, deletionLedgerRequired: literal(true) }),
  Budget: obj({ cpuMillis: int(1), memoryBytes: int(1, Number.MAX_SAFE_INTEGER), timeoutSeconds: int(1, 86400), inputBytes: int(0, Number.MAX_SAFE_INTEGER), outputBytes: int(0, Number.MAX_SAFE_INTEGER), egressHosts: arr(str()), maxCalls: int(0, 10000) }),
  // Rich values belong to ontology, not to dataset logical schema. File references never load bytes, URL or storage key.
  TypedValue: { oneOf: [obj({ type: literal('string'), value: { type: 'string', maxLength: 100000 } }), obj({ type: literal('decimal'), value: decimal }), obj({ type: literal('double'), value: double }), obj({ type: literal('integer'), value: { type: 'string', pattern: '^-?(0|[1-9][0-9]*)$' } }), obj({ type: literal('boolean'), value: bool }), obj({ type: literal('timestamp'), value: time, timezone: str(64) }), obj({ type: literal('date'), value: { type: 'string', format: 'date' } }), obj({ type: literal('binary'), encoding: literal('base64'), value: { type: 'string', pattern: '^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$', maxLength: 100000 } }), obj({ type: literal('geometry'), encoding: literal('wkt'), crs: id, value: str(100000) }), obj({ type: literal('struct'), value: { type: 'object', maxProperties: 100, additionalProperties: ref('TypedValue') } }), obj({ type: literal('array'), value: arr(ref('TypedValue'), 0, 1000) }), obj({ type: literal('media'), value: obj({ volume: ref('ResourceRef'), path: str(2048), revision: int(1), digest }) }), obj({ type: literal('attachment'), value: obj({ volume: ref('ResourceRef'), path: str(2048), revision: int(1), digest }) }), obj({ type: literal('null'), value: { type: 'null' } })] },
  ParameterValues: dictionary(ref('TypedValue')),
  LogicalColumn: { ...obj({ name: id, type: en('string', 'integer', 'decimal', 'double', 'boolean', 'date', 'timestamp', 'binary', 'geometry'), nullable: bool, precision: int(1, 38), scale: int(0, 38), timezone: str(64), crs: id }, ['precision', 'scale', 'timezone', 'crs']), allOf: [when('type', ['decimal'], { required: ['precision', 'scale'] }), when('type', ['timestamp'], { required: ['timezone'] }), when('type', ['geometry'], { required: ['crs'] })] },
  OntologyElementType: { oneOf: [obj({ type: en('string', 'integer', 'decimal', 'double', 'boolean', 'date', 'timestamp', 'binary', 'geometry'), precision: int(1, 38), scale: int(0, 38), timezone: str(64), crs: id }, ['precision', 'scale', 'timezone', 'crs']), obj({ type: literal('struct'), fields: arr(obj({ name: id, type: ref('OntologyElementType'), nullable: bool }), 1, 100) })] },
  OntologyColumn: { oneOf: [ref('LogicalColumn'), obj({ name: id, type: literal('struct'), nullable: bool, fields: arr(obj({ name: id, type: ref('OntologyElementType'), nullable: bool }), 1, 100) }), obj({ name: id, type: literal('array'), nullable: bool, elementType: ref('OntologyElementType') }), obj({ name: id, type: en('media', 'attachment'), nullable: bool, allowedVolumeIds: { ...arr(ref('ResourceRef'), 0, 100), uniqueItems: true } })] },
  ValueTypeConstraint: obj({ minimum: decimal, maximum: decimal, minLength: int(0, 100000), maxLength: int(0, 100000), minItems: int(0, 1000), maxItems: int(0, 1000), pattern: str(512), allowedValues: arr(ref('TypedValue'), 0, 100) }, ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'pattern', 'allowedValues']),
  ValueType: resource({ id, name: str(256), description: { type: 'string', maxLength: 2000 }, column: ref('OntologyColumn'), constraints: ref('ValueTypeConstraint'), revision: int(1), createdAt: time, updatedAt: time }, ['description']),
  SharedProperty: resource({ id, column: ref('OntologyColumn'), constraints: ref('ValueTypeConstraint'), valueType: nullable(ref('ResourceRef')), displayName: str(256), description: { type: 'string', maxLength: 2000 }, revision: int(1), createdAt: time, updatedAt: time }, ['description', 'valueType']),
  ValueTypePage: obj({ items: arr(ref('ValueType'), 0, 100), nextCursor: nullable(str(2048)) }),
  SharedPropertyPage: obj({ items: arr(ref('SharedProperty'), 0, 100), nextCursor: nullable(str(2048)) }),
  LogicalSchema: obj({ columns: arr(ref('LogicalColumn'), 1, 10000), schemaVersion: id }),
  PageInfo: obj({ nextCursor: nullable(str(2048)), filterDigest: digest, order: str(), expiresAt: time, limit: int(1, 1000), partial: bool }),
  Problem: obj({ type: uri, title: str(120), status: { type: 'integer', enum: [400, 401, 403, 404, 409, 412, 422, 429, 500, 503] }, code: en('invalid_schema', 'unauthenticated', 'forbidden', 'not_found', 'revision_conflict', 'idempotency_conflict', 'capability_unsupported', 'approval_required', 'lease_expired', 'fence_stale', 'quota_exceeded', 'dependency_unavailable', 'policy_revoked', 'snapshot_conflict', 'invalid_transition', 'query_in_trash', 'table_not_found', 'function_error', 'workspace_default', 'workspace_last', 'workspace_not_empty', 'credential_missing', 'oauth_exchange_failed', 'internal_error'), requestId: id, retryable: bool, details: arr(obj({ field: id, reason: en('required', 'invalid', 'conflict', 'denied', 'expired', 'unsupported', 'has_rows') }), 0, 100), errorClass: en('parse', 'binder', 'catalog', 'conversion', 'constraint', 'out_of_range', 'unsupported_type', 'invalid_parameter', 'unsupported_statement', 'invalid_input', 'result_too_large', 'function', 'other'), message: str(2000),
    // Refusal by criteria of sending an Action (422): ids of objects that do not meet the criteria that failed. Only leaves after allowing everyone to read; the screen shows the title.
    objects: arr(id, 0, 100) }, ['errorClass', 'message', 'objects']),
  IdempotencyReceipt: obj({ tenantId: id, subjectId: id, operation: id, key: str(128), payloadDigest: digest, result: ref('ResourceRef'), committedAt: time, expiresAt: time }),
  InputContract: obj({ schema: ref('LogicalSchema'), schemaDigest: digest }),
};
