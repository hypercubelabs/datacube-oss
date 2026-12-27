# Tess memory · DAT-25 · ADR-15

The long-term memory backend stores one row per revision in `tess.memories` and the human decision for each revision in `tess.memory_approvals`. Both tables enforce tenant-level FORCE RLS, belong to `tess_owner` without BYPASSRLS, and have entries in `contracts/concepts.yaml`. The API resolves identity, revocation, and delegation before every operation. The server determines state, ownership, confidence, and approval.

## Operations

| Operation | Route | Result |
|---|---|---|
| Remember, create, or update | `POST /v1/memories` | `Memory`, 201, quoted numeric ETag |
| Recall | `POST /v1/memories:recall` | `MemoryPage` containing only active revisions |
| List | `GET /v1/memories?scope=&state=&binding=&limit=` | Authorized `MemoryPage` |
| Read | `GET /v1/memories/{id}` | Proposal for the author or administrator, active version for other readers |
| History | `GET /v1/memories/{id}/history` | `MemoryHistory`, with proposals and rejections visible only to the author and administrators |
| Approve or reject | `POST /v1/memories/{id}/approve` or `/reject` | Empty body object `{}`, `Memory`, 201 |
| Forget | `POST /v1/memories/{id}/forget` | `DeletionCommand` → `MemoryForgetReceipt`, synchronous 200 |

All mutations require `Idempotency-Key`. Approve, reject, and forget also require `If-Match: "N"`. Updates use `MemoryRequest.target`, a memory reference with version `rN`. A stale revision returns 409.

For the same owner, scope, and binding, identical normalized text or Jaccard similarity of at least 0.8 selects the existing candidate. An additional origin still requires authorization. Updating a memory cannot change its scope or binding.

The original 202/`DeletionRequest` contract for forget remains specified for broader deletion support. This implementation adds a 200 response with an immediate memory receipt. It does not implement the generic deletion monitor. `Memory.origins` preserves submitted references. `Memory.sources` cites the memory revision's actual logical snapshot and content digest. It never invents a conversation snapshot.

## Rules and boundaries

### Activation and access

An explicit request to create personal memory activates it immediately. A personal memory extracted without an explicit request becomes a proposal the user can confirm. Project, workspace, and object memories always require a human owner or administrator to decide directly. Delegated approval is prohibited. A shared update keeps the active version until approval. Rejection records the decision and marks the candidate `superseded`.

- Personal memory belongs exclusively to its owner. Workspace memory requires current membership.
- Project memory uses the `project/read` policy. The service does not interpret unknown filters.
- Object memory uses the actual Ontology read path with row filtering, property restrictions, and tombstones. Administrator status alone grants no object access.
- Every read, including history and profile, rechecks the origins. Missing Ontology access or an unknown source causes denial.
- `sourceKind=conversation/comment` requires a matching reference. Conversation and comment sources depend on Tess's `originAccess` port. The API rejects these sources when the port is unavailable.
- The project module retains responsibility for project registration. Memory stores references and applies policy without creating a separate registry.

### Privacy and extraction

The service rejects passwords, known key patterns, Bearer or JWT tokens, payment card data, Brazilian CPF/CNPJ identifiers, and recognized identity documents before writing. These checks also cover reasons and metadata. If a message contains a secret, the entire message is discarded before extraction. The conservative pattern-based filter cannot guarantee universal secret or personal data detection.

Local rules reject live state such as status, deadlines, dates, assignees, balances, prices, stock levels, and monetary amounts. Recurring dates, such as closing the books on the fifth of every month, can be retained as agreements.

`createMemoryDecider` is the typed ADR-14 port. Only `local_rules` is active. The `jev` and `openai` adapters return 422 without sending data. The model can draft short text but cannot determine approval or permissions.

`extract()` is an asynchronous port for background use by Tess. It filters user messages before invoking the router, rechecks origins whenever a scope opens, and validates output before storing it. The administrator supplies the extractor policy (rules or cheapest permitted model). No transaction stays open during inference. This change adds no scheduler and leaves the dispatcher unchanged.

`profile()` supplies up to ten personal memories and ten workspace memories. Tess must record the IDs it uses in `ModelInvocation.memoryIds`.

### Limits

Each service instance defaults to `maxPersonal` of 60, `maxShared` of 200, and `minimumConfidence` of 0.9. Each count limit can be set as high as 1,000. Administrators configure the API with `DATACUBE_MEMORY_MAX_PERSONAL`, `DATACUBE_MEMORY_MAX_SHARED`, and `DATACUBE_MEMORY_MINIMUM_CONFIDENCE`. Invalid settings prevent startup.

List and recall return up to 100 entries without a total. The flag `partial=true` indicates more authorized entries. This F2 implementation has no cursor. Narrow results using scope and binding filters.

## Forget and restore

Forget inserts `resource_kind=memory` into Foundation's existing ledger and deletes all revisions and associated decisions in the same transaction. The trigger runs as SECURITY INVOKER and grants no BYPASSRLS. The ledger and memory INSERT use the same advisory lock. A tombstoned memory cannot receive a new revision.

The trigger runs before the ledger INSERT, including with `ON CONFLICT`, so repeated replay purges restored content. Reads also exclude IDs present in the ledger.

Remember, approve, and reject receipts store only the ID and revision. A replay rechecks authorization and reads the revision if it still exists. Forget leaves no recoverable text in these receipts. The existing backup process uses `pg_dump` for the entire database, including `tess`. Restore reapplies the ledger before allowing traffic. No file in `distribution/` changed.

## Focused validation and six atlas checks

Run one check at a time. Set `NODE_OPTIONS=--max-old-space-size=384` for type-checking.

```powershell
node platform/node_modules/typescript/bin/tsc -p platform/ai/memory/tsconfig.json
node platform/node_modules/typescript/bin/tsc -p platform/api/tsconfig.json
node --test platform/ai/memory/test/unit/privacy.test.ts
# Use disposable PostgreSQL 18, limited to 256 MiB. Never use the installation on port 8470.
# DATACUBE_TEST_PG_ADMIN_URL = administrator URL of this container.
# DATACUBE_MEMORY_TEST_CONTAINER = dat25-memory-proof (an optional suffix is allowed).
node --test --test-concurrency=1 platform/ai/memory/test/pg/api.test.ts platform/ai/memory/test/pg/memory.test.ts
```

| Check | Evidence and limitations |
|---|---|
| 1. Permissions | Backend tests passed for 30 queries with row-filter denial, recall, list, get, history, profile, private origin, another tenant, and revocation. Tess responses and MCP were outside this check. |
| 2. Secrets | Boundary checks passed. Writes were rejected before persistence, and messages containing secrets stayed out of router input, including with a substitute writer in the test. Verification with a real extractor is pending. |
| 3. Forget after restore | PostgreSQL checks passed with a real pre-deletion `pg_dump`, forget, `pg_restore` into a second disposable database, and two replays of the newer ledger. Zero revisions or decisions survived. Writes to the tombstoned ID and replay were rejected. The full CLI and installation backup flow was not run. |
| 4. Offline | CRUD and tsvector work without a provider or network calls. Testing the extractor with a real local model and networking disabled is pending on the runner. |
| 5. Interchangeable decision maker | Deterministic local rules and rejection of remote adapters passed. The same 50 conversations with Jev/Decisions and fallback under three seconds have not been measured. Both remain disabled. |
| 6. Portuguese quality | Not run. This requires a labeled corpus of 50 real conversations and a permitted model. No accuracy figure has been published. |

The full suite, SDK/MCP, frontend, installation update on port 8470, merge, and deployment were outside this work. Connecting the extraction and profile ports to the Tess conversation cycle and implementing Settings → Memories are separate tasks. Simulated responses cannot establish local model behavior or Portuguese quality.
