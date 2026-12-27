import {cliText} from '../strings.ts';
// Catalog commands (E1): catalogs, schemas, tables, volumes. They only use SDK.
import { collect } from '@datacube/sdk';
import type { Command, Ctx } from '../types.ts';
import { UsageError, jsonOption, limitOption, limitOptions, printList, printObject, readJsonFlag, str } from '../output.ts';

const etagOption = { type: 'string', description: cliText.explicitIfMatchTheCliReadsThe } as const;
const descriptionOptions = {
  description: { type: 'string', description: cliText.descriptionEmptyClearsIt },
  comment: { type: 'string', description: cliText.sameAsDescriptionDatabricksName },
} as const;

const textOf = (ctx: Ctx): string | undefined => {
  const v = str(ctx.flags.description) ?? str(ctx.flags.comment);
  return v;
};
const nullable = (v: string | undefined): string | null | undefined => (v === undefined ? undefined : v === '' ? null : v);
const tags = (v: string | undefined): string[] | undefined => (v === undefined ? undefined : v.split(',').map(t => t.trim()).filter(Boolean));

const refId = (o: { ref?: { id?: string } }): unknown => o.ref?.id;

// --- catalogs ----------------------------------------------------------------------------------
const catalogs: Command[] = [
  {
    path: ['catalogs', 'list'], summary: cliText.listCatalogs, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().catalogs.list(limitOptions(ctx)));
      printList(ctx, rows, [
        { header: cliText.name3, get: r => r.name }, { header: cliText.owner, get: r => r.ownerSubjectId },
        { header: cliText.createdAt, get: r => r.createdAt }, { header: cliText.description, get: r => r.description },
      ]);
    },
  },
  {
    path: ['catalogs', 'get'], summary: cliText.showACatalog, usage: cliText.name, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      printObject(ctx, await ctx.client().catalogs.get(ctx.args[0]!), ['name', 'ownerSubjectId', 'createdAt', 'description', 'metadataRevision', ['id', refId]]);
    },
  },
  {
    path: ['catalogs', 'create'], summary: cliText.createACatalog, usage: cliText.name2, options: { json: jsonOption }, maxArgs: 1,
    async run(ctx) {
      const body = { ...(ctx.args[0] ? { name: ctx.args[0] } : {}), ...readJsonFlag(ctx.flags.json) };
      if (typeof body.name !== 'string') throw new UsageError(cliText.enterANameDatacubeCatalogsCreateName);
      printObject(ctx, await ctx.client().catalogs.create(body as { name: string }), ['name', 'ownerSubjectId', 'createdAt', ['id', refId]]);
    },
  },
  {
    path: ['catalogs', 'update'], summary: cliText.updateACatalogDescription, usage: cliText.name, options: { ...descriptionOptions, etag: etagOption, json: jsonOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const json = readJsonFlag(ctx.flags.json);
      const description = nullable(textOf(ctx)) ?? (json && ('description' in json || 'comment' in json) ? ((json.description ?? json.comment) as string | null) : undefined);
      if (description === undefined) throw new UsageError(cliText.provideDescriptionOrJsonDescription);
      const updated = await ctx.client().catalogs.update(ctx.args[0]!, { description, etag: str(ctx.flags.etag) });
      printObject(ctx, updated, ['name', 'description', 'metadataRevision']);
    },
  },
];

// --- schemas -----------------------------------------------------------------------------------
const schemas: Command[] = [
  {
    path: ['schemas', 'list'], summary: cliText.listSchemasInACatalog, usage: cliText.catalog3, options: { limit: limitOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const rows = await collect(ctx.client().schemas.list(ctx.args[0]!, limitOptions(ctx)));
      printList(ctx, rows, [
        { header: cliText.fullName, get: r => `${r.catalog}.${r.name}` }, { header: cliText.owner, get: r => r.ownerSubjectId },
        { header: cliText.createdAt, get: r => r.createdAt }, { header: cliText.description, get: r => r.description },
      ]);
    },
  },
  {
    path: ['schemas', 'get'], summary: cliText.showASchema, usage: cliText.catalogSchema, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      printObject(ctx, await ctx.client().schemas.get(ctx.args[0]!), ['catalog', 'name', 'ownerSubjectId', 'createdAt', 'description', 'metadataRevision']);
    },
  },
  {
    path: ['schemas', 'create'], summary: cliText.createASchema, usage: cliText.schemaCatalogOrCatalogSchema, options: { json: jsonOption }, maxArgs: 2,
    async run(ctx) {
      const json = readJsonFlag(ctx.flags.json) ?? {};
      let name = ctx.args[0];
      let catalogName = ctx.args[1];
      if (name && !catalogName && name.includes('.')) [catalogName, name] = name.split('.', 2);
      name = (json.name as string | undefined) ?? name;
      catalogName = (json.catalogName as string | undefined) ?? (json.catalog_name as string | undefined) ?? catalogName;
      if (!name || !catalogName) throw new UsageError(cliText.usageDatacubeSchemasCreateSchemaCatalog);
      printObject(ctx, await ctx.client().schemas.create({ name, catalogName }), ['catalog', 'name', 'ownerSubjectId', 'createdAt']);
    },
  },
  {
    path: ['schemas', 'update'], summary: cliText.updateASchemaDescription, usage: cliText.catalogSchema, options: { ...descriptionOptions, etag: etagOption, json: jsonOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const json = readJsonFlag(ctx.flags.json);
      const description = nullable(textOf(ctx)) ?? (json && ('description' in json || 'comment' in json) ? ((json.description ?? json.comment) as string | null) : undefined);
      if (description === undefined) throw new UsageError(cliText.provideDescriptionOrJsonDescription);
      printObject(ctx, await ctx.client().schemas.update(ctx.args[0]!, { description, etag: str(ctx.flags.etag) }), ['catalog', 'name', 'description', 'metadataRevision']);
    },
  },
];

// --- tables ------------------------------------------------------------------------------------
const tables: Command[] = [
  {
    path: ['tables', 'list'], summary: cliText.listTablesInASchema, usage: cliText.catalogSchema2, options: { limit: limitOption }, minArgs: 2, maxArgs: 2,
    async run(ctx) {
      const rows = await collect(ctx.client().tables.list(ctx.args[0]!, ctx.args[1]!, limitOptions(ctx)));
      printList(ctx, rows, [
        { header: cliText.fullName, get: r => `${r.catalog}.${r.schema}.${r.name}` }, { header: cliText.version, get: r => r.version },
        { header: cliText.owner, get: r => r.ownerSubjectId }, { header: cliText.updatedAt, get: r => r.updatedAt },
      ]);
    },
  },
  {
    path: ['tables', 'get'], summary: cliText.showATableColumnsAllowedByThe, usage: cliText.catalogSchemaTable, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const t = await ctx.client().tables.get(ctx.args[0]!);
      if (ctx.globals.output === 'json') return printObject(ctx, t);
      printObject(ctx, t, ['catalog', 'schema', 'name', 'format', 'classification', 'quality', 'ownerSubjectId', 'createdAt', 'updatedAt', 'description', 'tags', 'metadataRevision', ['columns', o => (o.columns as { name: string; type?: string }[]).map(c => c.name).join(', ')]]);
    },
  },
  {
    path: ['tables', 'delete'], summary: cliText.removeATableRecoverWithTablesUndrop, usage: cliText.catalogSchemaTable, options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      await ctx.client().tables.delete(ctx.args[0]!, { etag: str(ctx.flags.etag) });
      ctx.out.stdout(ctx.globals.output === 'json' ? '{}\n' : `${cliText.table}${ctx.args[0]}${cliText.removedUseDatacubeTablesListDroppedTo}`);
    },
  },
  {
    path: ['tables', 'update'], summary: cliText.updateATableDescriptionAndTags, usage: cliText.catalogSchemaTable,
    options: { ...descriptionOptions, tags: { type: 'string', description: cliText.commaSeparatedTagsEmptyClearsThem }, etag: etagOption, json: jsonOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const json = readJsonFlag(ctx.flags.json) ?? {};
      const w = ctx.client();
      let description = nullable(textOf(ctx)) ?? ((json.description ?? json.comment) as string | null | undefined);
      let tagList = tags(str(ctx.flags.tags)) ?? (json.tags as string[] | undefined);
      if (description === undefined && tagList === undefined) throw new UsageError(cliText.provideDescriptionAndOrTags);
      if (description === undefined || tagList === undefined) {
        // The server requires both fields: what has not been informed stays as it is.
        const current = await w.tables.get(ctx.args[0]!);
        description ??= current.description ?? null;
        tagList ??= current.tags ?? [];
      }
      printObject(ctx, await w.tables.update(ctx.args[0]!, { description, tags: tagList, etag: str(ctx.flags.etag) }), ['catalog', 'schema', 'name', 'description', 'tags', 'metadataRevision']);
    },
  },
  {
    path: ['tables', 'update-column'], summary: cliText.updateAColumnCommentAndTags, usage: cliText.catalogSchemaTableColumn,
    options: { comment: { type: 'string', description: cliText.commentEmptyClearsIt }, tags: { type: 'string', description: cliText.commaSeparatedTagsEmptyClearsThem }, etag: etagOption, json: jsonOption }, minArgs: 2, maxArgs: 2,
    async run(ctx) {
      const json = readJsonFlag(ctx.flags.json) ?? {};
      const w = ctx.client();
      let comment = nullable(str(ctx.flags.comment)) ?? (json.comment as string | null | undefined);
      let tagList = tags(str(ctx.flags.tags)) ?? (json.tags as string[] | undefined);
      if (comment === undefined && tagList === undefined) throw new UsageError(cliText.provideCommentAndOrTags);
      if (comment === undefined || tagList === undefined) {
        const current = (await w.tables.get(ctx.args[0]!)).columnMetadata?.find(c => c.name === ctx.args[1]);
        comment ??= current?.comment ?? null;
        tagList ??= current?.tags ?? [];
      }
      printObject(ctx, await w.tables.updateColumn(ctx.args[0]!, ctx.args[1]!, { comment, tags: tagList, etag: str(ctx.flags.etag) }));
    },
  },
  {
    path: ['tables', 'list-dropped'], summary: cliText.listRemovedTablesThatCanStillBe, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().tables.listDropped(limitOptions(ctx)));
      printList(ctx, rows, [
        { header: 'Id', get: r => r.dataset.id }, { header: cliText.fullName, get: r => `${r.catalog}.${r.schema}.${r.name}` },
        { header: cliText.removedAt, get: r => r.droppedAt }, { header: cliText.restoreUntil, get: r => r.restorableUntil },
      ]);
    },
  },
  {
    path: ['tables', 'undrop'], summary: cliText.restoreARemovedTable, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) {
      printObject(ctx, await ctx.client().tables.undrop(ctx.args[0]!), ['catalog', 'schema', 'name', 'updatedAt']);
    },
  },
  {
    path: ['tables', 'sample'], summary: cliText.requestATableSampleDatacubeExtensionReturns, usage: cliText.catalogSchemaTable,
    options: { limit: { type: 'string', description: cliText.sampleRows1To100 } }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const raw = str(ctx.flags.limit);
      const run = await ctx.client().tables.sample(ctx.args[0]!, raw === undefined ? {} : { limit: Number(raw) });
      printObject(ctx, run, ['state', ['runId', refId], 'createdAt']);
    },
  },
];

// --- volumes -----------------------------------------------------------------------------------
const volumes: Command[] = [
  {
    path: ['volumes', 'list'], summary: cliText.listVolumesInASchema, usage: cliText.catalogSchema2, options: { limit: limitOption }, minArgs: 2, maxArgs: 2,
    async run(ctx) {
      const rows = await collect(ctx.client().volumes.list(ctx.args[0]!, ctx.args[1]!, limitOptions(ctx)));
      printList(ctx, rows, [
        { header: cliText.fullName, get: r => `${r.catalog}.${r.schema}.${r.name}` }, { header: 'Id', get: r => r.ref.id },
        { header: cliText.owner, get: r => r.ownerSubjectId }, { header: cliText.comment, get: r => r.comment },
      ]);
    },
  },
  {
    path: ['volumes', 'create'], summary: cliText.createAVolume, usage: cliText.catalogSchemaNameManaged, options: { comment: { type: 'string', description: cliText.comment }, json: jsonOption }, maxArgs: 4,
    async run(ctx) {
      const json = readJsonFlag(ctx.flags.json) ?? {};
      const [catalogName, schemaName, name, positionalType] = ctx.args;
      const volumeType = String(json.volumeType ?? positionalType ?? 'MANAGED').toUpperCase();
      if (volumeType === 'EXTERNAL') throw new UsageError(cliText.externalVolumesAreNotAvailableInDatacube);
      if (volumeType !== 'MANAGED') throw new UsageError(`${cliText.invalidVolumeType}${volumeType}${cliText.managedOnly}`);
      const comment = str(ctx.flags.comment) ?? (json.comment as string | null | undefined);
      const input = {
        catalogName: (json.catalogName as string | undefined) ?? catalogName, schemaName: (json.schemaName as string | undefined) ?? schemaName,
        name: (json.name as string | undefined) ?? name,
      };
      if (!input.catalogName || !input.schemaName || !input.name) throw new UsageError(cliText.usageDatacubeVolumesCreateCatalogSchemaName);
      printObject(ctx, await ctx.client().volumes.create({ ...input as { catalogName: string; schemaName: string; name: string }, comment }), ['catalog', 'schema', 'name', ['id', refId], 'comment', 'ownerSubjectId', 'revision']);
    },
  },
  {
    path: ['volumes', 'read'], summary: cliText.showAVolume, usage: cliText.idCatalogSchemaVolume, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      printObject(ctx, await ctx.client().volumes.read(ctx.args[0]!), ['catalog', 'schema', 'name', ['id', refId], 'comment', 'ownerSubjectId', 'revision', 'createdAt', 'updatedAt']);
    },
  },
  {
    path: ['volumes', 'delete'], summary: cliText.removeAVolume, usage: cliText.idCatalogSchemaVolume, options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      await ctx.client().volumes.delete(ctx.args[0]!, { etag: str(ctx.flags.etag) });
      ctx.out.stdout(ctx.globals.output === 'json' ? '{}\n' : `Volume ${ctx.args[0]}${cliText.removed}`);
    },
  },
];

export const catalogCommands: Command[] = [...catalogs, ...schemas, ...tables, ...volumes];
