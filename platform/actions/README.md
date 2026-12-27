# @datacube/actions (DAT-42, DAT-61, DAT-108)

## Full Actions (DAT-108)

The API accepts definitions with `parameters`, `rules` and `submissionCriteria` and preserves existing `input` plus `step: set` definitions. Supported rules include `createObject` (required primary key, initial properties and optional links), `modifyObject` (multiple operational properties), `deleteObject`, `createLink` and `deleteLink`. The object key still determines projected links. Link rules operate on existing manual relationships. Deletion previews include links removed implicitly and respect restrict, unlink and tombstone behavior.

### Parameters and rules

An Action and each of its parameters can have an optional `displayName` of up to 256 characters, equivalent to a Foundry display name. The technical API name (`actionId` or `name`) stays fixed after publication. Forms, previews, Approvals, history, search and the approvals inbox show the display name and fall back to the technical name.

- A `value` parameter uses LogicalColumn. The `object` and `objectList` kinds use an object type and references. A value can default to a property of an earlier object parameter. Explicit input takes precedence.
- A simple value parameter (text, integer, decimal, date or date and time) can have `allowedValues`. Supply 1 to 100 distinct non-null options. A fixed default must appear in the list. Proposals with other values are rejected.
- Any parameter can use `visibleWhen`, the equivalent of Foundry's “Show when.” The condition `{parameter, operator: 'is' | 'is not', value}` references an earlier simple or Boolean value parameter with a fixed default or no default. If the parameter has a list of options, the condition must use one of them. Evaluation uses the submitted value or its default. Without a value, `is` evaluates to false. A hidden field is optional and keeps its default. Supplying it in a proposal returns 400 on that field. Invocation uses the input resolved at proposal time.

Rules can use parameters, object properties, static values and the user's ID or groups. They read the state before the Action runs. Changes to the same object compile into one final edit. The last assignment wins, and `steps` retains each rule for audit. An Action cannot modify or delete an object it just created or create the same object twice.

### Batch proposals and criteria

The full `POST /v1/action-proposals` format accepts `input: {}`, `inputs: [...]` and `readSet: [...]`. Each input set uses TypedValue for values and `{object: ObjectRef}` or `{objects: ObjectRef[]}` for references. One proposal, preview, approval and invocation cover the entire batch. Local limits are 100 input sets, 50 parameters and 50 rules per definition, 1,000 edits, 1,000 objects read and 1 MiB of expanded edits. A create-only proposal can have an empty readSet. Unknown fields and invalid types are rejected.

Criteria can reference the user's ID or groups, parameters and properties. They support `is`, `is not`, `is less than`, `is greater than or equals`, `includes`, `includes any`, `is included in`, `each is`, `each is not` and all/any/none trees. The service rejects negated membership tests, including nested expressions and tests in the second operand.

Once authorization succeeds for all objects, properties and link endpoints, a failed criterion returns the root message in Problem.message (422). For criteria that read object parameters, Problem.objects lists up to 100 input objects that still fail the condition when each is substituted alone for the parameter. The UI can then display each object's title. Neither `none` nor user-only criteria identify an object. The service evaluates criteria at proposal time and again at invocation with the current identity.

Every preview read rechecks authorization and redacts references, including those inside inputs and properties used only for defaults or criteria. Proposing, approving and invoking require read and write access to the affected data. Missing access in the full format returns 404. Invocation locks the entire readSet, including objects that are only read, rebuilds the plan, compares revisions and links and applies the changes within a savepoint. A denial rolls back objects, links, the index, outbox entries and the audit of the effects. The denial record survives. Both formats share human approval, separation of duties and idempotency.

Migration `ontologia/0004_action_edits.sql` preserves local creations and deletions during reprojection. Migration `acoes/0032_action_rules.sql` adds immutable inputs, edits and read dependencies to proposals. Tables retain FORCE RLS. DAT-108 introduced no new writeback, external effects, automation or screens.

Tests in `test/pg/rules.test.ts` and the DAT-108 HTTP scenario in `api/test/pg/actions.test.ts` use real PostgreSQL and the API. The SDK and CLI initially had no Actions groups. Only the generated SDK types changed.

## Object type roles

In the absence of a specific rule on `action/<id>`, a person's Editor or Owner role on a type used by the current definition can also grant read, propose, approve and invoke permissions. The check considers every `typeId` in the spec. Assign roles on the type's Security tab. See `authorize` in [`src/runtime.ts`](src/runtime.ts).

Only Editor and Owner have `propose` on `object-type`. Reading the type through Viewer or a read rule alone does not grant access to the Action. Creating a definition still requires the workspace rule. Effects must pass the property's read and write checks on the type. When `separationOfDuties` applies, proposers cannot approve their own proposals.

## Actions on interfaces (pilot validation, finding 14)

An Action can target an interface, following the *Actions on interfaces* model in Palantir Foundry. One rule then applies across the types that implement that interface. The pilot used a “Collection item” interface with four types.

- **Parameter.** Use `{kind: 'object' | 'objectList', interfaceId, interfaceVersion: 'vN'}` under the `ActionParameter` contract. The definition pins an interface version. It accepts any object whose type implements that version, and lists can mix types.
- **Publication.** In `checkRulesDefinition` the publisher needs read access to the interface. The affected types are those the publisher can read that implement the pinned version (`ontology.implementingTypes`). Each appears in `typeVersions` and `affectedTypes`. For each type, `writableProperties` contains the property bound through its implementation. Publication fails with 422 if there are no eligible types. `modifyObject` accepts only interface properties. For each property, at least one type must bind it to a property that Actions can modify, excluding keys, projected links and media. Otherwise the service returns 422 with the reason. Value sources and submission criteria read interface properties.
- **Proposal, approval and application.** `planRules` resolves each object to its concrete type. The type must appear in `typeVersions` and still implement the pinned interface version. `ontology.interfaceImplementation` only requires read access to the type. The implementation maps each interface property to its local property, including in defaults and criteria. A missing binding rejects the proposal with 422, the message and the affected object (`Problem.objects`), without writing anything. Each `ActionEdit` carries the concrete `typeId` and local property name. The preview, Approvals, Action Log and object history therefore show each object's concrete type and title.
- **Per-type authorization.** The write path remains unchanged. `authorizeActionEdits` and `applyActionEdits` check read and write access to every object and property on its own type. Viewer, Editor and Owner roles (#376) apply to every type in the definition because `actionTypeIds` includes all types in `typeVersions`. The service checks the “Actions” and “User edits” switches (#377) on each selected concrete type. Separation of duties (`separationOfDuties`) still applies. An Editor of one type who is only a Viewer of another can propose a change to the first. Adding an object of the second type rejects the entire proposal with 404 and no effects.
- **UI.** The wizard offers “Interface” as a target for Modify and Delete. The parameter dialog lets the user choose between a type and an interface. The property dialog lists interface properties and their bindings for each type. The Action form lists readable objects across all implementing types, with a title and type for each. Map and Workshop offer the Action for objects of any implementing type.

### Differences from Foundry

- **Publication fixes the set of types.** Foundry reaches any type implementing the interface. Datacube includes the types that implemented it and were readable by the publisher at publication time. A type that starts implementing the interface later requires a new Action version. Until then, a proposal for that type returns an explanation. This keeps `typeVersions`, `writableProperties` and type-role authorization pinned per version, consistent with other Actions (ADR-23).
- **Object creation and link rules require concrete types.** Foundry lets users select a type when creating an interface object and supports links using interface link constraints. Datacube rejects a link rule or `createObject.links` with an interface parameter (422 `capability_unsupported`). `createObject` still requires a concrete type.
- **Function rules.** As in Foundry, an Action with an interface parameter cannot use a Function rule (422).
- **Log.** Foundry does not yet record Actions on interfaces in the Action Log. Datacube logs them with the concrete type of each change.
- **Per-type controls.** There is no separate “Interface action control.” Use the type's “Actions” and “User edits” switches to exclude it from Actions.
- **Proposer access.** Only owners and administrators can read the interface, which has no Security screen. Proposers only need to read the concrete type. When the interface is unreadable, the form shows the definition's types (`affectedTypes`) and the server checks each object.

Tests in `test/pg/interface-rules.test.ts` (service with real PostgreSQL) and `api/test/pg/interface-action-rules.test.ts` (HTTP with real tokens) cover a person proposing on Delivery and Order and a second person approving and applying. The proposer cannot self-approve. A role on only one of the required types results in rejection without effects. Missing property bindings identify the rejected object. Criteria identify objects by concrete type. The tests also cover invalid definitions and a type that starts implementing the interface after publication. UI checks live in `frontend/scripts/actions-bodies.test.mjs` and `screens-probe.mjs`.

## Original behavior (DAT-42 / DAT-61)

The Actions group owns immutable versioned **definitions**, **proposals** with previews, **human approval** and **invocations** that modify an ontology object in a single transaction. Code lives in `src/`, migrations in [`db/migrations/acoes`](../db/migrations/acoes/0001_acoes.sql) and routes in [`api/src/modules/actions.ts`](../api/src/modules/actions.ts). ADR-23 explains who can approve, how long approval lasts and which checks repeat.

```sh
cd platform
npm run typecheck --workspace @datacube/actions
npm run test:unit --workspace @datacube/actions      # ActionSubmission vectors, approvers, spec, digests, retry
npm run test:db --workspace @datacube/actions        # Requires DATACUBE_TEST_PG_ADMIN_URL (see ../README.md)
```

## Workflow

1. **Definition.** The operator service uses `registerDefinition` with the `create` policy on `action/<id>`. The original definition specifies typed input, one `set` step for one **operational** object property and time limits. Registration rejects derived and source properties using ownership from the current ontology type version. External effects, `writeback`, compensation, automation and approval without a human return 422.
2. **Proposal.** At `POST /v1/action-proposals`, a person or Tess acting on their behalf submits the definition, input and **readSet** (the target and its observed revision, one object in F2). The server validates input and confirms that the person can read the object at that revision, read the target property because the preview displays it, and write it. It stores an expiring **preview** containing the expected effect and `previewDigest` in `preview`. The object stays unchanged.
3. **Approval.** `POST /v1/action-proposals/{id}/approval` uses `If-Match` set to the proposal revision. **Only a human session can approve.** The service rejects service accounts and Tess with 403 and audits the attempt. The person confirms the `previewDigest` and `inputDigest` they saw. A definition can require separation of duties to prevent self-approval.
4. **Invocation.** The approver calls `POST /v1/action-invocations`. The service rechecks the session, policy, approval, bindings, digests recomputed from database contents, policy version, read permissions and **revision of each object read**. It then writes all changes **in one transaction**. The operational compare-and-swap updates the object, search index, `ontology.object_updated` event and write audit. The transaction also records the invocation with its local receipt, the `action.invocation_committed` event, the `actions.invoke` audit record and the idempotency receipt. The response is 202 with `state = committed`. The write itself produces the receipt, avoiding a separate read as the caller. If a row filter hides the changed object from the caller, they can still retrieve the receipt with GET.

| Route | Access |
|---|---|
| `GET /v1/action-definitions/{id}` | `read` policy on the Action |
| `GET /v1/action-definitions?limit=&cursor=` | Current published versions readable by the session |
| `GET /v1/action-proposals?state=&mine=&limit=&cursor=` | Approval queue, the caller's proposals or readable history (DAT-61) |
| `POST/GET /v1/action-proposals`, `GET /v1/action-proposals/{id}` | A person alone or with Tess can propose (`propose`). Reading requires `read` and access to the objects in the readSet. |
| `POST /v1/action-proposals/{id}/approval` | A person without delegation (`approve`) |
| `GET /v1/approvals?limit=&cursor=`, `GET /v1/approvals/{id}` | `read` and access to the proposal preview, including objects and columns |
| `POST /v1/action-invocations`, `GET /v1/action-invocations/{id}` | Only the approver can invoke (`invoke`). |

A missing human, expired or revoked approval, approval for another proposal, changed preview or input, revoked policy, object changed after a read, or replaced definition results in rejection. The only effects are an audit entry and any `expired` or `invalidated` proposal state. ADR-23 lists the codes.

The same `Idempotency-Key` returns **the same receipt**. Two submissions apply a proposal once because the service locks the proposal and the database allows only one invocation per proposal. `retryTransient` retries the transaction up to three times for transient PostgreSQL conflicts (`40001`, `40P01`). The definition's `timeoutSeconds` (1 to 30 seconds) caps the transaction through PostgreSQL 17+ `transaction_timeout`. The service deducts elapsed time since BEGIN.

## Actions and approval queues (DAT-61)

All three lists return `{items, nextCursor}`. The `limit` range is 1 to 100, with a default of 20. Definitions sort by ID and include only the current version. Proposals and approvals sort by most recent creation or decision, with ID as the tie-breaker.

- `state=pending` (alias `preview`) without `mine=true` returns only proposals this human session can approve. The checks cover `read` and `approve` permissions, readable preview and readSet, deadlines, object revision, current definition and policy versions, and separation of duties where required.
- `mine=true` restricts results to proposals originating from the session subject, including through Tess. Together with `state=pending`, it includes the subject's pending proposals even when someone else must approve them.
- Omitting `state` returns readable history. Other states use the effective state, including expiration. Reading the queue has no side effects. POST rechecks the conditions in the transaction.

There is no global count. Each item passes the same authorization checks as its detail view **before** the limit applies. Only another visible item triggers a cursor. Hidden rows cannot trigger one. The cursor carries the last visible key, uses a signature with an installation-derived key, lasts up to five minutes and binds the list, filters, tenant, workspace, subject, delegation, groups, purpose and policy version. A policy change requires a restart. Each page checks access again. Pagination does not preserve a snapshot across requests. DAT-61 added no tables or migrations.

Run `node --test --test-concurrency=1 api/test/pg/actions-lists.test.ts` from `platform/` with disposable PostgreSQL. DAT-61 extended the contract additively. UI integration and installation updates were outside that task.

## Executions, history and applying on approval (DAT-245)

- **Editable source properties.** `modifyObject` accepts operational and source properties except keys, projected-link foreign keys and media (see `ontology/README.md`). The definition's `writableProperties` marks source properties with `owner: source` and `effect: writeback`.
- **Before and after values.** The invocation records one entry in `acoes.invocations.receipt.changes` per modified property, created or deleted object and link. For each property it stores the value read when applying the change and the new value. Older executions lack the earlier value (`beforeRecorded: false`) and derive the new value from the proposal.
- **`GET /v1/action-invocations?action=&object=&type=&proposal=&since=&limit=&cursor=`** returns applied executions, newest first, with the proposer, approver and reason, person applying the change, time and changes. It powers the Action type Log, object “View history” and type Usage tab. Each item requires a readable proposal (Action `read` policy and readable preview) and current read access to each changed object. Only currently readable properties include before and after values. Filtering by an unreadable or missing Action or object returns 404. The signed cursor follows the other lists.
- **Proposer.** `ActionProposal` carries `proposerSubjectId` and `createdAt` from the same row used by the Approvals inbox, keeping both screens consistent.
- **Apply on approval.** The proposal screen sends `apply: true` when approving, as in the Approvals inbox (DAT-187) and Foundry proposal acceptance. If application fails, the approval remains in place and “Apply action” retries it.

Tests include `test/pg/executions.test.ts` and the DAT-245 scenario in `api/test/pg/actions-lists.test.ts`.

## Tables and concepts

- `acoes.actions` stores immutable `action` definitions.
- `acoes.proposals` stores `action-proposal` records.
- `acoes.approvals` stores one `approval` decision per proposal. The database also enforces `subject_kind = 'human'`.
- `acoes.invocations` stores one immutable `action-invocation` per proposal.

All tables enforce FORCE RLS per tenant. The application can change only proposal and approval state and revision. Triggers in `acoes/0002` accept valid transitions only. A revoked or expired decision can never regain approval, and terminal states cannot reopen. There are no writeback or automation tables.

## Fixture

[`src/fixture.ts`](src/fixture.ts) defines “Change the operational delivery date” (`alterar-data-entrega`) on `delivery`. Inputs are `delivery` (the object ID) and `newDate`. The Action sets `operationalDate`, then the ontology recomputes `delayDays` and `isLate`. Use `deliveryDateAction({ separationOfDuties: true })` to require a separate approver.

## SEC-08 tests

| Criterion | Evidence |
|---|---|
| Missing human, expired or revoked approval, approval for another proposal, altered preview or input, revoked policy or changed object all produce a refusal without effects. | [invoke.test.ts](test/pg/invoke.test.ts), [approvals.test.ts](test/pg/approvals.test.ts) (service) and [api/test/pg/actions.test.ts](../api/test/pg/actions.test.ts) (HTTP) |
| Two concurrent submissions apply once. The same key returns the same receipt. Retries are bounded. | [concurrency.test.ts](test/pg/concurrency.test.ts), [retry.test.ts](test/unit/retry.test.ts) |
| Text saying “approved” in data or model output can never become an Approval. Only a person can approve. | [approvals.test.ts](test/pg/approvals.test.ts), [acoes.test.ts](../db/test/pg/acoes.test.ts) (database) |
| Tenant B cannot see or approve anything in tenant A. Writeback and automation are absent. | [api/test/pg/actions.test.ts](../api/test/pg/actions.test.ts), [acoes.test.ts](../db/test/pg/acoes.test.ts) |
| Contract `ActionSubmission` vectors exercise the implementation. | [protocols.test.ts](test/unit/protocols.test.ts) |

## Limits of the original task

- Each proposal has one effect and its `readSet` contains one object, the target. Effect lists and computed steps belong to F3. External effects, compensation, automation and `approval = policy` are unavailable in this scope.
- Publishing a policy rule while a proposal is pending leaves it valid. Even creating a table publishes a rule. The queue and approval step recheck the approver's current access, including approval on the Action and read and write access on each object. The approver takes responsibility for the change, so the service does not recheck the proposer's access. After approval but before application, publishing any rule in the workspace invalidates the proposal. This conservative approach has a short exposure window because approval expires after 10 minutes by default.
- The **write** row filter applies only at invocation. The proposal checks property-level access. The `revokeApproval` service has no route in the v1 contract.
- An `ObjectRef` returned in a proposal carries the `sourceSnapshot` for the current reader. It is opaque to callers without dataset access. Comparisons always use the revision.
- Policy, definition and membership are read once at READ COMMITTED. A revocation of `invoke` between the read and commit goes unseen. The service rechecks object read and write access under a row lock. Reusing the key returns the recorded view for 24 hours. The deletion ledger and restore have yet to account for Actions. A proposal can retain values from a subsequently deleted object. This belongs to F2 backup and deletion work (DAT-52).
- ADR-23 covers the IdP prerequisite that a service must never receive a human `sub` without `act`, and recent authentication via `auth_time`.
- Proposals have no text search or index. Authorized lists are available through DAT-61. Backups already include the schema via `pg_dump`. A tombstoned object causes invocation to fail closed.

## Functions and effects (DAT-126)

The rule `{kind:"function",functionId,version,arguments}` pins a Function version and supports `effects:[{kind:"notification",destinationId,label}]`. The Functions service executes the Function. The proposal stores the result (`function_runs`) and invocation rebuilds the same plan. The invocation transaction queues notifications for the notification gateway and stores receipts in `acoes.action_effects`. Use `POST /v1/action-effects/{id}/resend` to resend.
