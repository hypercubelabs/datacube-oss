import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { common } from '../src/common.mjs';
import {querySnippets,snippetExamples,snippetRejected} from '../src/query-snippets.mjs';
import {marketplace,marketplaceExamples,marketplaceRejected} from '../src/marketplace.mjs';
import {openSharing,openSharingExamples,openSharingRejected} from '../src/open-sharing.mjs';
import {migrationProjects,migrationProjectExamples,migrationProjectRejected} from '../src/migration-projects.mjs';
import { runtimes, runtimeExamples, runtimeRejected } from '../src/runtimes.mjs';
import { permissions } from '../src/permissions.mjs';
import { permissionExamples, permissionRejected } from '../fixtures/permissions.mjs';
import { foundation } from '../src/foundation.mjs';

import { compute } from '../src/compute.mjs';
import { data } from '../src/data.mjs';
import {discovery,discoveryExamples,discoveryRejected} from '../src/discover.mjs';
Object.assign(data,discovery);
import { extendDataSchemas } from '../src/data-policies.mjs';
extendDataSchemas(data);
import { extendCatalogSchemas } from '../src/catalog-governance.mjs';
extendCatalogSchemas(data);
import { actions } from '../src/actions.mjs';
import { notifications } from '../src/notifications.mjs';
Object.assign(actions, notifications);
import { alerts } from '../src/alerts.mjs';
import { automate } from '../src/automate.mjs';
import { approvalInbox } from '../src/approval-inbox.mjs';
import { ontologyBranches, ontologySuggestions } from '../src/ontology-branches.mjs';
import { volumes } from '../src/volumes.mjs';
import { volumeFixtures } from '../fixtures/volumes.mjs';
import { apps } from '../src/apps.mjs';
import { metricViews, metricViewExamples, metricViewRejected } from '../src/metric-views.mjs';
import { dashboards } from '../src/dashboards.mjs';
import { notebooks } from '../src/notebooks.mjs';
import {visualPrep,visualPrepExamples,visualPrepRejected} from '../src/visual-prep.mjs';
import {documentAgents,documentAgentExamples,documentAgentRejected} from '../src/document-agents.mjs';
import {features,featureExamples,featureRejected} from '../src/features.mjs';
import {tracking,trackingExamples,trackingRejected} from '../src/tracking.mjs';
import {registeredModels,registeredModelExamples,registeredModelRejected} from '../src/registered-models.mjs';
import {aiGateway,gatewayExamples,gatewayRejected} from '../src/ai-gateway.mjs';
import {playground,playgroundExamples,playgroundRejected} from '../src/playground.mjs';
import { extendCertificationSchemas } from '../src/certification.mjs';
extendCertificationSchemas([foundation,['WorkspaceAsset','WorkspaceEntry']],[notebooks,['NotebookDocument']],[apps,['Application']],[dashboards,['DashboardListItem']]);
import { jobs } from '../src/jobs.mjs';
import { jobExamples, jobRejected } from '../fixtures/jobs.mjs';
import { queryhistory } from '../src/queryhistory.mjs';
import { collaboration } from '../src/collaboration.mjs';
import { collaborationExamples, collaborationRejected } from '../fixtures/collaboration.mjs';
import { notebookExamples, notebookRejected } from '../fixtures/notebooks.mjs';
import { catalogHistory } from '../src/catalog-history.mjs';
import { tess } from '../src/tess.mjs';
import { tessAgents } from '../src/tess-agents.mjs';
Object.assign(tess, tessAgents);
import { tessGlobal } from '../src/tess-global.mjs';
Object.assign(tess, tessGlobal);
import { tessMcp } from '../src/tess-mcp.mjs';
import { tessConnectors } from '../src/tess-connectors.mjs';
Object.assign(tess, tessMcp);
Object.assign(tess, tessConnectors);
import { tessMcpExamples, tessMcpRejected } from '../fixtures/tess-mcp.mjs';
import { tessConnectorExamples, tessConnectorRejected } from '../fixtures/tess-connectors.mjs';
import { tessGlobalExamples, tessGlobalRejected, tessGlobalVariants } from '../fixtures/tess-global.mjs';
import { assistantExamples, assistantRejected } from '../fixtures/tess-assistant.mjs';
import { tessAgentsExamples, tessAgentsRejected } from '../fixtures/tess-agents.mjs';
import { ai } from '../src/ai.mjs';
import {semanticSearch} from '../src/semantic-search.mjs';
import {logic} from '../src/logic.mjs';
import {userEvaluations} from '../src/user-evaluations.mjs';
import {evaluationExamples,evaluationRejected,evaluationVariants} from '../fixtures/user-evaluations.mjs';
import {logicExamples,logicRejected,logicVariants} from '../fixtures/logic.mjs';
import {semanticExamples,semanticRejected} from '../fixtures/semantic-search.mjs';
Object.assign(ai,semanticSearch);
Object.assign(ai,logic);
Object.assign(ai,userEvaluations);
Object.assign(examples,evaluationExamples);
rejected.push(...evaluationRejected);
acceptedVariants.push(...evaluationVariants);
Object.assign(examples,logicExamples);
rejected.push(...logicRejected);
acceptedVariants.push(...logicVariants);
Object.assign(examples,semanticExamples);
rejected.push(...semanticRejected);
import {agentStudio} from '../src/agent-studio.mjs';
import {studioExamples,studioRejected} from '../fixtures/agent-studio.mjs';
Object.assign(tess,agentStudio);
Object.assign(examples,studioExamples);
rejected.push(...studioRejected);
import { operations } from '../src/operations.mjs';
import { settings } from '../src/settings.mjs';
import { settingsExamples, settingsRejected } from '../fixtures/settings.mjs';
Object.assign(operations, settings);
import { requests } from '../src/requests.mjs';
import { extendActionRules } from '../src/action-rules.mjs';
extendActionRules(actions, requests);
import { openapi } from '../src/openapi.mjs';
import { extensionSchemas, extensionExamples, extensionRejected, extensionVariants } from '../src/backend-extensions.mjs';
import { actionRulesExamples, actionRulesRejected } from '../fixtures/action-rules.mjs';
import { examples, rejected, acceptedVariants } from '../fixtures/examples.mjs';
import { protocolCases } from '../fixtures/protocol-cases.mjs';
Object.assign(examples, actionRulesExamples);
rejected.push(...actionRulesRejected);
Object.assign(examples, assistantExamples);
Object.assign(examples, metricViewExamples);
rejected.push(...metricViewRejected);
Object.assign(examples, {
  SessionWorkspace: { workspaceId: 'workspace-fixture', name: 'Fixture Workspace' },
  NotificationDestinationCreate: { name: 'Webhook de operações', type: 'webhook', config: { type: 'webhook', url: 'https://notify.example.invalid/hook' } },
  NotificationDestinationUpdate: { name: 'Webhook de operações', type: 'webhook', config: { type: 'webhook', url: 'https://notify.example.invalid/hook' } },
  NotificationDestination: { id: 'destination-1', name: 'Webhook de operações', type: 'webhook', revision: 1, createdAt: '2026-10-23T00:00:00.000Z', updatedAt: '2026-10-23T00:00:00.000Z' },
  NotificationDestinationPage: { items: [], nextCursor: null },
  NotificationDeliveryRequest: { destinationId: 'destination-1', source: { kind: 'alert', id: 'alert-1' } },
  NotificationDelivery: { id: 'delivery-1', destinationId: 'destination-1', source: { kind: 'alert', id: 'alert-1' }, state: 'queued', attempts: 0, attemptLog: [], createdAt: '2026-10-23T00:00:00.000Z', updatedAt: '2026-10-23T00:00:00.000Z' },
  NotificationAttempt: { id: 'attempt-1', deliveryId: 'delivery-1', number: 1, state: 'failed', occurredAt: '2026-10-23T00:00:00.000Z', finishedAt: null, errorCode: 'network' },
});
rejected.push(...[
  ['SessionWorkspace', {}], ['NotificationDestinationCreate', {}], ['NotificationDestinationUpdate', {}], ['NotificationDestination', {}], ['NotificationDestinationPage', {}], ['NotificationDeliveryRequest', {}], ['NotificationDelivery', {}], ['NotificationAttempt', {}],
].map(([schema, data]) => ({ schema, name: `${schema}: obrigatório ausente`, data })));
rejected.push(...assistantRejected);
Object.assign(examples, settingsExamples);
Object.assign(common, runtimes);
Object.assign(examples, runtimeExamples);
rejected.push(...runtimeRejected);
rejected.push(...settingsRejected);
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const registry = YAML.parse(fs.readFileSync(path.join(root, 'concepts.yaml'), 'utf8'));
export const concepts = [...registry.concepts, ...registry.v1_concepts];
Object.assign(examples,discoveryExamples);
rejected.push(...discoveryRejected);
export const schemas = {};
Object.assign(requests,querySnippets);
Object.assign(requests,marketplace);
Object.assign(requests,openSharing);
Object.assign(requests,migrationProjects);
Object.assign(examples,migrationProjectExamples);
rejected.push(...migrationProjectRejected);
Object.assign(examples,marketplaceExamples);
Object.assign(examples,openSharingExamples);
rejected.push(...marketplaceRejected);
rejected.push(...openSharingRejected);
Object.assign(examples,snippetExamples);
rejected.push(...snippetRejected);
Object.assign(requests,visualPrep);
Object.assign(requests,tracking);
Object.assign(requests,features);
Object.assign(requests,documentAgents);
Object.assign(examples,trackingExamples);
Object.assign(examples,featureExamples);
Object.assign(examples,documentAgentExamples);
rejected.push(...trackingRejected);
rejected.push(...featureRejected,...documentAgentRejected);
const documentReceipt=Object.fromEntries(['ref','state','provider','model','modelRevision','reproducibility','policyVersion','usage','attempts'].map(key=>[key,examples.ModelInvocation[key]]));
Object.assign(examples,{DocumentAgentReceipt:documentReceipt,DocumentAgentReply:{state:'failed',invocation:documentReceipt,output:null}});
rejected.push({schema:'DocumentAgentReceipt',name:'no-raw-answer',data:{...documentReceipt,answer:'not allowed'}},{schema:'DocumentAgentReply',name:'no-forged-identity',data:{state:'failed',invocation:documentReceipt,output:null,tenantId:'other'}});
Object.assign(requests,registeredModels);
Object.assign(examples,registeredModelExamples);
rejected.push(...registeredModelRejected);
Object.assign(requests,aiGateway);
Object.assign(examples,gatewayExamples,{GatewayModelCreated:{model:examples.Model,policy:examples.RoutingPolicy},GatewayModelDetail:{model:examples.Model,policies:[],usage:gatewayExamples.GatewayUsage}});
rejected.push(...gatewayRejected);
Object.assign(requests,playground);
Object.assign(examples,playgroundExamples,{PlaygroundReply:{state:'succeeded',invocation:examples.ModelInvocation}});
rejected.push(...playgroundRejected);
Object.assign(examples,visualPrepExamples,{VisualPrepPreview:{nodeId:'source',run:examples.Run},VisualPrepHistory:{items:[]}});
Object.assign(examples,{VisualPrepHistoryItem:{run:examples.Run,version:'v1',at:'2026-11-01T00:00:00.000Z',archived:false,historyRevision:1,canArchive:true}});
rejected.push({schema:'VisualPrepHistoryItem',name:'history-revision-positive',data:{...examples.VisualPrepHistoryItem,historyRevision:0}});
rejected.push(...visualPrepRejected,{schema:'VisualPrepPreview',name:'VisualPrepPreview: obrigatório ausente',data:{}},{schema:'VisualPrepHistory',name:'VisualPrepHistory: obrigatório ausente',data:{}});
for (const family of [common, permissions, foundation, compute, data, volumes, actions, alerts, automate, approvalInbox, ontologyBranches, ontologySuggestions, apps, metricViews, dashboards, jobs, queryhistory, collaboration, catalogHistory, ai, tess, operations, requests, extensionSchemas]) for (const [name, schema] of Object.entries(family)) {
  if (schemas[name]) throw new Error(`Duplicate schema: ${name}`);
  const owner = concepts.find(c => c.id === registry.schema_ownership[name]);
  if (!owner) throw new Error(`Schema without owner: ${name}`);
  schemas[name] = { title: name, description: `V1 contract for ${owner.name}. Owner group: ${owner.group}.`, 'x-owner': owner.group, 'x-concept': owner.id, ...schema };
}
const document = { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'https://schemas.datacube.example.invalid/v1/datacube.schema.json', title: 'Datacube v1', description: 'Schema library. Validate a specific definition by $ref. The container itself is not a valid instance.', $defs: schemas, not: {} };
const json = value => JSON.stringify(value, null, 2) + '\n';
Object.assign(examples, tessAgentsExamples);
Object.assign(examples, tessGlobalExamples);
rejected.push(...tessGlobalRejected);
Object.assign(examples, tessMcpExamples);
rejected.push(...tessMcpRejected);
Object.assign(examples, tessConnectorExamples);
rejected.push(...tessConnectorRejected);
acceptedVariants.push(...tessGlobalVariants);
acceptedVariants.push(...extensionVariants);
rejected.push(...tessAgentsRejected);
Object.assign(examples, notebookExamples);
Object.assign(examples, collaborationExamples);
rejected.push(...collaborationRejected);
examples.NotebookReadResponse = examples.NotebookDocument;
acceptedVariants.push({ name: 'NotebookReadResponse: contrato legado preservado', schema: 'NotebookReadResponse', data: examples.Notebook });
// DAT-281 (VDP-02): Job job running Visual data prep (Schedule of the screen).
acceptedVariants.push({ name: 'JobTask: Visual data prep', schema: 'JobTask', data: { id: 'preparacao', kind: 'visual_preparation', visualPreparation: { id: 'recipe-1' } } });
rejected.push({ schema: 'JobTask', name: 'JobTask: Visual data prep sem id', data: { id: 'preparacao', kind: 'visual_preparation', visualPreparation: {} } }, { schema: 'JobTask', name: 'JobTask: Visual data prep com parâmetros', data: { id: 'preparacao', kind: 'visual_preparation', visualPreparation: { id: 'recipe-1' }, parameters: {} } });
rejected.push(...notebookRejected);
acceptedVariants.push({ name: 'FunctionParameter: tipo com maiúscula (RT_Item), DAT-140', schema: 'FunctionParameter', data: { name: 'item', type: 'object', objectType: 'RT_Item', links: [] } });
rejected.push({ schema: 'FunctionParameter', name: 'tipo de objeto fora da regra do id de tipo', data: { name: 'item', type: 'object', objectType: '_Item', links: [] } });
rejected.push({ name: 'NotebookReadResponse: objeto sem contrato', schema: 'NotebookReadResponse', data: { executionMode: 'stateless' } });
function dictionaryMarkdown() {
  let result = '# Contract dictionary v1\n\nGenerated from `contracts/concepts.yaml`. Edit the source to update this page. F0 defines the intended layout. The YAML `storage` field still records the original storage. Names such as `group.collection` describe proposed logical units in PostgreSQL, with references to blobs and snapshots. `local-document` serves only as input for imports. Indexes are derived. An alias shares its canonical concept’s contract and storage.\n\n| Concept | Source | Owner | Contract | Proposed canonical storage | Alias |\n|---|---|---|---|---|---|\n';
  for (const c of concepts) result += `| ${c.id} | ${registry.concepts.includes(c) ? 'legacy' : 'atlas v1'} | ${c.group} | [${c.contract.split('/').at(-1)}](../../contracts/${c.contract}) | ${c.canonical_storage} | ${c.alias_of || '—'} |\n`;
  result += '\n## Eleven convergence rules\n\n';
  for (const u of registry.unifications) result += `- **${u.id}** (${u.concepts.join(', ')}): ${u.rule}\n`;
  result += '\n## Datacube Database CDF history tables\n\n';
  result += '- **Metadata columns** use `pg_change_type`, `pg_lsn`, `pg_xid`, `pg_timestamp` and `pg_sort_by`. Catalog column names cannot start with `_`. If a source column has the same name as a metadata column, the service skips the table and issues a warning.\n';
  result += '- **Column types** map `smallint`, `integer` and `bigint` to integer, `boolean` to boolean, `date` to date, and `timestamp` or `timestamptz` to timestamp. All other types become strings, including `numeric`, `real`, `double precision`, `text`, `varchar`, `char`, `uuid`, `json`, `jsonb`, `bytea`, `time`, `interval`, enums and arrays. The writer supports decimal values but no source type maps to decimal here.\n';
  result += '- **Snapshots and streaming**. The initial snapshot reads the table in pages by `ctid` over multiple cycles while the replication slot collects changes. History can include duplicates or intermediate row versions during the snapshot. The stream applies changes in `pg_sort_by` order to converge on the final state. History records changes without guaranteeing an exact point-in-time copy.\n';
  result += '\n## Interface routes\n\nEvery route shares identity and policy enforcement. The group responsible for a screen does not take ownership of the concepts it uses. The guard checks the existing inventory and the contract check validates the links.\n\n| Route | Screen group | Concepts used |\n|---|---|---|\n';
  for (const route of registry.routes) result += `| ${route.path} | ${route.group} | ${route.concepts.join(', ')} |\n`;
  return result;
}
const volumeExamples = {};
const volumeRejected = [];
volumeFixtures(volumeExamples, (schema, name, mutate) => { const data = structuredClone(volumeExamples[schema]); mutate(data); volumeRejected.push({schema,name,data}); });
export const outputs = new Map([
  ['v1/datacube.schema.json', json(document)],
  ['v1/openapi.json', json(openapi(schemas))],
  ['fixtures/valid.json', json({ ...examples, ...jobExamples, ...permissionExamples, ...volumeExamples, ...extensionExamples })],
  ['fixtures/rejected.json', json([...rejected, ...jobRejected, ...permissionRejected, ...volumeRejected, ...extensionRejected])],
  ['fixtures/accepted-variants.json', json(acceptedVariants)],
  ['fixtures/protocols.json', json(protocolCases)],
  ['../docs/contratos/dicionario-v1.md', dictionaryMarkdown()],
]);
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [name, value] of outputs) { const target = path.resolve(root, name); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, value); }
  console.log(`${Object.keys(schemas).length} schemas; ${concepts.length} concepts; ${registry.routes.length} routes; generated artifacts.`);
}
