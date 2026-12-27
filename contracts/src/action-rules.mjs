import { ref, str, en, arr, int, bool, literal, obj, id, nullable, dictionary, time } from './common.mjs';

const semver = { type: 'string', pattern: '^(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})$' };

// DAT-108: Actions' own schemas; TypedValue and LogicalColumn of the other groups do not change.
export function extendActionRules(actions, requests) {
  const source = { oneOf: [obj({ parameter: id, property: id }, ['property']), obj({ static: ref('TypedValue') }), obj({ user: en('id', 'groups') })] };
  // Conditional field visibility (Foundry: "Show when"): the parameter appears when a previous value parameter is (or is not) the given value.
  const visibleWhen = obj({ parameter: id, operator: en('is', 'is not'), value: ref('TypedValue') });
  Object.assign(actions, {
    ActionValueSource: source,
    // Pilot validation: `name` is the technical name (API name, fixed in the rules); `displayName` is the free name that the form, the previous and the history show (Palantir: display name and API name apart).
    ActionParameter: { oneOf: [
      // `allowedValues`: List of parameter options (Foundry: multiple choice restriction); the form shows a list and the server refuses value outside of it.
      obj({ name: id, displayName: str(256), kind: literal('value'), column: ref('OntologyColumn'), required: bool, default: source, allowedValues: arr(ref('TypedValue'), 1, 100), visibleWhen }, ['default', 'displayName', 'allowedValues', 'visibleWhen']),
      obj({ name: id, displayName: str(256), kind: en('object', 'objectList'), typeId: id, required: bool, visibleWhen }, ['displayName', 'visibleWhen']),
      // Pilot Validation (Actions on interfaces, Palantir Foundry): object or list of objects of any kind that implements the interface in
      // the fixed version. Each object solves for its concrete type and the interface properties have seen the type by implementation.
      obj({ name: id, displayName: str(256), kind: en('object', 'objectList'), interfaceId: id, interfaceVersion: { type: 'string', pattern: '^v[1-9][0-9]{0,8}$' }, required: bool, visibleWhen }, ['displayName', 'visibleWhen']),
    ] },
    ActionInputs: dictionary({ oneOf: [ref('TypedValue'), obj({ object: ref('ObjectRef') }), obj({ objects: arr(ref('ObjectRef'), 1, 1000) })] }),
    ActionRule: { oneOf: [
      obj({ kind: literal('modifyObject'), target: id, properties: { ...dictionary(source), minProperties: 1, maxProperties: 50 } }),
      obj({ kind: literal('createObject'), typeId: id, primaryKey: source, properties: dictionary(source), links: arr(obj({ relation: id, target: id }), 0, 50) }, ['links']),
      obj({ kind: literal('deleteObject'), target: id }),
      obj({ kind: en('createLink', 'deleteLink'), source: id, target: id, relation: id }),
      // DAT-126: rule calculated by Published Function (fixed version); returns ontology editions.
      obj({ kind: literal('function'), functionId: id, version: semver, arguments: dictionary(ref('FunctionRuleArgument')) }),
    ] },
    FunctionRuleArgument: { oneOf: [obj({ parameter: id }), obj({ static: ref('TypedValue') })] },
    ActionEffect: obj({ kind: literal('notification'), destinationId: id, label: str(80) }),
    ActionFunctionRun: obj({ entry: int(0, 99), rule: int(0, 49), functionId: id, version: semver, executionId: id, edits: int(0, 1000) }),
    ActionEffectReceipt: obj({ id, invocationId: id, index: int(0, 4), kind: literal('notification'), destinationId: id, destinationType: nullable(en('email', 'slack', 'webhook', 'teams', 'pagerduty')), label: str(80), state: en('not_queued', 'queued', 'sending', 'delivered', 'failed'), attempts: int(0, 1000), sends: int(0, 1000), summary: str(300), canResend: bool, createdAt: time, updatedAt: time }),
    ActionCondition: { oneOf: [
      obj({ left: source, operator: en('is', 'is not', 'is less than', 'is greater than or equals', 'includes', 'includes any', 'is included in', 'each is', 'each is not'), right: source }),
      obj({ operator: en('all', 'any', 'none'), conditions: arr(ref('ActionCondition'), 1, 20) }),
    ] },
    ActionEdit: obj({ kind: en('modifyObject', 'createObject', 'deleteObject', 'createLink', 'deleteLink'), typeId: id, objectId: id, properties: ref('ParameterValues'), targetId: id, relation: id, relationRevision: nullable(int(1)), implicit: bool, steps: arr(obj({ kind: en('modifyObject', 'deleteObject'), entry: int(0, 99), rule: int(0, 49) }), 1, 1000), entry: int(0, 99), rule: int(0, 49) }, ['targetId', 'relation', 'relationRevision', 'implicit', 'steps']),
    // Pilot validation: `actionId` is the technical name; `displayName` is the free name (with space and accent) shown on the screens.
    // Deadlines: the proposal is worth 1 min to 30 days (standard 7 days) and the approval of 30 s to 7 days (standard 10 min), never beyond the end of the proposal (ADR-23).
    // Form sections (Foundry: form sections): title, optional description, collected when opening and its parameters, in the order in which they appear.
    // A parameter is in a section at most; those not in any one appear before the sections.
    ActionFormSection: obj({ id, displayName: str(256), description: str(1000), collapsed: bool, parameters: arr(id, 0, 50) }, ['description', 'collapsed']),
    // Where Action is in Workspace (Foundry: the projeto/pasta of the resource). `folder` null: has not been stored in a folder; `path` null: the folder exists but who does not read it.
    ActionLocation: obj({ folder: nullable(ref('ResourceRef')), path: nullable(str(32768)) }),
    ActionLocationRequest: obj({ parent: ref('ResourceRef') }),
    RulesActionDefinitionRequest: obj({ actionId: id, displayName: str(256), parameters: arr(ref('ActionParameter'), 0, 50), rules: arr(ref('ActionRule'), 1, 50), submissionCriteria: arr(obj({ condition: ref('ActionCondition'), failureMessage: str(1000) }), 0, 20), separationOfDuties: bool, proposalTtlSeconds: int(60, 2592000), approvalTtlSeconds: int(30, 604800), timeoutSeconds: int(1, 30) }, ['displayName', 'submissionCriteria', 'separationOfDuties', 'proposalTtlSeconds', 'approvalTtlSeconds', 'timeoutSeconds']),
  });
  requests.ActionDefinitionRequest = { anyOf: [requests.ActionDefinitionRequest, ref('RulesActionDefinitionRequest')] };
  actions.ActionDefinition.properties.input = { anyOf: [actions.ActionDefinition.properties.input, obj({ parameters: arr(ref('ActionParameter'), 0, 50) })] };
  actions.ActionDefinition.properties.rules = arr(ref('ActionRule'), 1, 50);
  actions.ActionDefinition.properties.submissionCriteria = actions.RulesActionDefinitionRequest.properties.submissionCriteria;
  actions.ActionDefinition.properties.maxBatchItems = literal(100);
  actions.ActionDefinition.properties.displayName = str(256);
  actions.ActionDefinition.properties.writableProperties.minItems = 0;
  // Input legacy remains mandatory; in new format it is {} and the set of parameters are left in inputs.
  requests.ActionProposalRequest.properties.inputs = arr(ref('ActionInputs'), 1, 100);
  requests.ActionProposalRequest.properties.readSet.minItems = 0;
  actions.ActionProposal.properties.readSet.minItems = 0;
  actions.ActionProposal.properties.effects.minItems = 0;
  actions.ActionProposal.properties.inputs = arr(ref('ActionInputs'), 1, 100);
  actions.ActionProposal.properties.edits = arr(ref('ActionEdit'), 1, 1000);
  // DAT-126: effects after Approve (aviso/webhook by notification destinations), receipts and executions of Function of the proposal.
  actions.RulesActionDefinitionRequest.properties.effects = arr(ref('ActionEffect'), 0, 5);
  actions.ActionDefinition.properties.effects = arr(ref('ActionEffect'), 0, 5);
  // DAT-248: Form sections, writeback (editions need to go to the writeback dataset of each type that Action changes) and online editing
  // (the table cell opens this Action; requires an object parameter and Modify rules with properties coming from value parameters).
  for (const target of [actions.RulesActionDefinitionRequest, actions.ActionDefinition]) Object.assign(target.properties, { sections: arr(ref('ActionFormSection'), 0, 20), writeback: bool, inlineEdits: bool });
  requests.ActionProposalRequest.properties.functionRuns = dictionary(id);
  actions.ActionProposal.properties.functionRuns = arr(ref('ActionFunctionRun'), 0, 100);
  actions.ActionInvocation.properties.effects = arr(ref('ActionEffectReceipt'), 0, 5);
  // Pilot validation: who originated the proposal and when, from the same line as the approval box reads (origin_subject_id, created_at).
  actions.ActionProposal.properties.proposerSubjectId = id;
  actions.ActionProposal.properties.createdAt = time;
  // Applied executions, read from the invocation record (acoes.invocations with proposal and approval): Log of the type of action, object
  // editing history and Use of the object type. `before` is the value read at the time of applying (null when execution is prior to this record:
  // beforeRecorded = false); only objects and properties that read can now be left.
  Object.assign(actions, {
    ActionExecution: obj({
      invocation: ref('ResourceRef'), proposal: ref('ResourceRef'), definition: ref('ResourceRef'),
      proposedBy: obj({ kind: en('person', 'tess', 'automation'), subjectId: id }), proposedAt: time,
      approvedBy: obj({ subjectId: id, decidedAt: time, reason: nullable(str(500)) }),
      appliedBy: id, appliedAt: time,
      changes: arr(obj({ kind: en('modifyObject', 'createObject', 'deleteObject', 'createLink', 'deleteLink'), typeId: id, objectId: id, property: nullable(id), relation: nullable(id), targetId: nullable(id), before: nullable(ref('TypedValue')), after: nullable(ref('TypedValue')), beforeRecorded: bool }), 0, 1000),
    }),
    ActionExecutionPage: obj({ items: arr(ref('ActionExecution'), 0, 100), nextCursor: nullable(str(2048)) }),
  });
}
