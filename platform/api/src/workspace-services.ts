import { Refusal } from '@datacube/contracts-ts';
import { createRunsService } from '@datacube/runs';
import { createQueriesService } from '@datacube/queries';
import { createNotebooksService } from '@datacube/notebooks';
import { createAppsService } from '@datacube/apps';
import { createDashboardsService } from '@datacube/dashboards';
import type { ApiContext } from './module.ts';
import type { SecurityRuntime } from './auth.ts';

// Composition of shared operations: content continues in the owners services.
export function workspaceServices(context: ApiContext, security: SecurityRuntime) {
  const { catalog, ontology, policy } = security;
  if (!catalog || !ontology) throw new Refusal(503, 'dependency_unavailable');
  const runs = context.runs ?? createRunsService({ policy });
  const queries = createQueriesService({ catalog, runs, policy });
  const notebooks = createNotebooksService({ catalog, runs, queries, policy, cursorKey: policy.versionKey });
  const apps = createAppsService({ catalog, ontology, queries, policy,actions:security.actions });
  const dashboards = createDashboardsService({ catalog, queries, apps, policy });
  return { catalog, runs, queries, notebooks, apps, dashboards };
}
