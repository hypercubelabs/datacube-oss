// DAT-131: port that lets the ontology branch read and publish Action types (owner remains Actions; ontology doesn't matter this package).
import { Denied, hidden } from '@datacube/catalog';
import type { BranchActionPort } from '@datacube/ontology';
import { createDefinition, getDefinition, loadAction } from './definitions.ts';
import { isRulesSpec } from './rules-model.ts';
import type { Runtime } from './runtime.ts';

export function branchActionPort(rt: Runtime): BranchActionPort {
  return {
    async head(s, i, id, version, ctx) {
      const row = await loadAction(s, i.principal.workspaceId, id, version);
      if (!row) return null;
      // Reading the definition goes through the policy of action; only definitions by rules enter branch.
      const seen = await getDefinition(rt, s, i, id, version === undefined ? undefined : `v${version}`, ctx);
      if (seen instanceof Denied) return seen;
      if (!isRulesSpec(row.spec)) return hidden();
      const spec = row.spec;
      return {
        revision: row.version_no,
        request: {
          actionId: spec.actionId, ...(spec.displayName ? { displayName: spec.displayName } : {}), parameters: spec.parameters, rules: spec.rules, submissionCriteria: spec.submissionCriteria,
          ...(spec.effects?.length ? { effects: spec.effects } : {}),
          ...(spec.sections?.length ? { sections: spec.sections } : {}), ...(spec.writeback ? { writeback: true } : {}), ...(spec.inlineEdits ? { inlineEdits: true } : {}),
          separationOfDuties: spec.invariants.includes('separation-of-duties'),
          proposalTtlSeconds: spec.proposalTtlSeconds, approvalTtlSeconds: spec.approvalTtlSeconds, timeoutSeconds: spec.timeoutSeconds,
        },
      };
    },
    async apply(s, i, id, request, expected, key, ctx) {
      const created = await createDefinition(rt, s, i, request, expected, key, ctx);
      return created instanceof Denied ? created : { revision: created.revision };
    },
  };
}
