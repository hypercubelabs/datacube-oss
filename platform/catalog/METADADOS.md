# Catalog metadata (DAT-70)

`PUT /v1/catalogs/{catalog}` and `PUT /v1/catalogs/{catalog}/schemas/{schema}` accept `{description: string | null}`. Their GET and list responses include `description` and `metadataRevision`.

`PUT /v1/tables/{catalog}/{schema}/{table}` accepts `{description: string | null, tags: string[]}`. `PUT /v1/tables/{catalog}/{schema}/{table}/columns/{column}` accepts `{comment: string | null, tags: string[]}`. Supply at most 20 distinct tags of 1 to 64 characters each. Descriptions and comments can contain up to 2,000 characters. The table GET response includes `columnMetadata` only for authorized columns.

Every PUT requires `Idempotency-Key` and `If-Match: "N"`. Table and namespace revisions use `metadataRevision`. Each column uses `columnMetadata[].revision`, initially 1. PUT responses include an ETag. Reusing a key with a different body or revision returns 409. Repeating an identical operation revalidates read access and returns the original receipt. Writing without read access returns 404.

Physical schemas and snapshot versions remain unchanged. Table metadata follows its logical name, even when ingestion replaces the associated dataset. `dados_owner` owns the new column metadata table, which enforces ENABLE/FORCE RLS per tenant.

Run `platform/api/test/pg/catalog-metadata.test.ts` and `platform/catalog/test/pg/metadata.test.ts` against a disposable 256 MiB PostgreSQL instance. They cover the contract, headers, concurrent CAS, replay after column restrictions, tenant and workspace scope, ownership and FORCE RLS. The UI and shared installation are outside this backend package.
