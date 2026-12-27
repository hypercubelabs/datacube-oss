# Capability catalog · DAT-197

The `@datacube/ai-capabilities` package (T4, part 1) generates versioned metadata from OpenAPI and an explicitly reviewed pilot selection. Tess (DAT-176) reads the generated catalog and runs its own handlers in `platform/ai/tess/src/capabilities.ts`. Generation calls no model, database, or API.

Each overlay entry defines the tool name and argument schema, handler and version, required migration, and compatible versions. The `executionEnabled` flag stays false. A workspace-specific table controls activation. Merging the code never activates capabilities.

## Files and review

- `generated/operations.json` is the raw inventory of 601 operations at the time of this delivery. Each entry has a stable `api:<operationId>` ID, method, path, and input and output schemas. References resolve relative to `contracts/v1/`. Digests pin the original documents. Inclusion alone cannot prove that a handler exists.
- `pilot.json` fixes the denominator at six operations. It records reviewed schemas and modes, four API modules, and 79 individual exclusions with reasons and owners. Neither the size of OpenAPI nor the number of available handlers determines this denominator.
- `overlay.json` contains a manually reviewed policy per operation covering permissions, sources, classification, risk, approval, idempotency, cancellation, retry, and synthetic examples. The HTTP verb alone cannot determine policy.
- `generated/catalog.json` contains the six eligible operations with their overlays and version. Every entry has `executionEnabled=false`.
- `generated/coverage.md` reports manifest coverage, functional limits, and raw inventory in separate sections.

The six targets are reading a run and its structured failure, inspecting attempt metadata, explaining a pipeline version, proposing a dashboard, proposing a database connection, and proposing database ingestion with SecretRef.

**Error log access is limited.** The current contract offers no stdout or stderr download. `Attempt.partialArtifacts` contains a reference only. It grants no access and contains no log content. The report records this exclusion and identifies Foundation as its owner. Cataloging six out of six operations still leaves some pilot scenarios uncovered.

**Dashboard, connection, and ingestion are proposal targets.** Their actual handlers write directly and lack the human approval step required for this integration. Cataloging them grants Tess no authority to call them. The overlay requires human approval bound to `inputDigest`, `previewDigest`, the catalog version, policy, and relevant revisions. The approval adapter is outside this package. The security references are `platform/actions/src/approvals.ts` and ADR-23. They require a current approval, human identity, and exact digests. The catalog itself cannot serve as approval.

The connection HTTP contract accepts a plaintext password or SecretRef. The pilot accepts **only SecretRef** with provider, id, and revision. Examples follow that restriction and run against the actual validators. Ingestion uses the reviewed connection without receiving the secret value. The conservative classification leaves current owner labels and decisions in force.

## Generate and verify

Run these commands from `platform/`.

```sh
npm run generate --workspace @datacube/ai-capabilities
npm run check --workspace @datacube/ai-capabilities
npm run test:unit --workspace @datacube/ai-capabilities
```

The platform's `npm run test:unit` includes this package through its workspace list. Only the affected workspace ran for this task. The full suite was outside scope. Tests use Node.js 24, platform dependencies, and actual Fastify module registrations without opening a port or calling the handlers. The helper selects four modules from the active registry in `api/src/modules.ts` using the same encapsulation as `buildApp`.

Validation requires a match between each eligible operation, manifest entry, and handler. Every route in the four modules must also be classified in both directions. A new route without a contract, manifest entry, or exclusion fails validation. An exclusion whose handler has disappeared also fails.

Validation rejects duplicate IDs, missing schemas, broken transitive references, overlays without operations, missing manifests or handlers, a reduced denominator, or a proposed write reclassified as a read.

### Intentional failure check

From the repository root, run the negative fixture.

```sh
node --test platform/ai/capabilities/test/fixtures/orphan-handler.mjs
```

The command **must exit with 1** and report `Handler has no matching operation: GET /v1/catalog-fixture-orphan`, with one failed test and no skips. The positive suite launches this fixture in a subprocess and requires that exact failure. An import error cannot satisfy the check. The fixture stays outside the `test/unit/*.test.mjs` glob to keep the positive suite meaningful.

## Versioning and forward compatibility

`version.sourceDigest` identifies the contents of `contracts/v1` and `platform/api/src` (contracts and HTTP sources) independently of the commit. Squash merges, rebases, and ordinary merges leave generated outputs current unless a contract or handler actually changes. The digest excludes timestamps, hostnames, absolute paths, and random numbers.

`version.digest` binds the manifest content and digests of contracts, HTTP sources, generator, overlay, and pilot. Canonical key ordering and LF line endings make the output stable. Tests compare two generations byte for byte. A policy change updates the version even if the contract commit stays the same.

The package exports `readCatalog()` and `assertCompatible(catalog, {sourceDigest, digest})`. Future executions must persist both values and reject a version mismatch or a modified digest. Never silently switch to the latest catalog. A digest identifies content and provides neither a signature nor proof of human approval. Resource owners remain responsible for rechecking identity, permissions, SecretRef, and resources at the point of use.

To expand the pilot, review operations, schemas, policy, and exclusions together. Assign a new selection identity in `pilot.json`, update the denominator explicitly, and regenerate. Never remove an operation to conceal a missing handler.

## Validation for this delivery

All 12 tests passed without skips. Generation, verification, and the negative check passed. The frontend check covered 659 modules and 174 tables with no errors. The frontend build passed with pre-existing warnings about CSS, mixed dynamic and static imports, and chunk size. This work included no installation, database, external model, or Tess quality testing. The installations on ports 8470 and 8480 remained untouched.

`knowledge: none` — The package and task record document the derived catalog and pilot policy. The work changed no domain rule and introduced no decision requiring an ADR.
