import { digest } from '@datacube/contracts-ts';
import type { ActionDefinition, ActionEffect, ActionFormSection, ActionInputs, ActionParameter, ActionRule, RulesActionDefinitionRequest } from '@datacube/contracts-ts';
import { ref, versionLabel } from './model.ts';
import type { ActionRow, Scope } from './model.ts';

export interface RulesSpec {
  actionId: string;
  /** Free name shown on the screens (with space and accent); `actionId` continues the technical name. Absent in old settings. */
  displayName?: string;
  parameters: ActionParameter[];
  rules: ActionRule[];
  submissionCriteria: NonNullable<RulesActionDefinitionRequest['submissionCriteria']>;
  /** Warnings and webhooks after Approv (notification destinations). Absent in old settings. */
  effects?: ActionEffect[];
  /** Form sections (Foundry: form sections). Absent in old and unsectioned settings. */
  sections?: ActionFormSection[];
  /** Edits need to go to the writeback dataset of each type that Action changes (checked in publication). */
  writeback?: boolean;
  /** The object table cell opens this Action. */
  inlineEdits?: boolean;
  typeVersions: Record<string, string>;
  writableProperties: ActionDefinition['writableProperties'];
  preconditions: string[];
  invariants: string[];
  proposalTtlSeconds: number;
  approvalTtlSeconds: number;
  timeoutSeconds: number;
}
export const isRulesSpec = (spec: ActionRow['spec']): spec is RulesSpec => 'rules' in spec;
/** Object parameter of a type, or of any kind that implements an interface (Actions on interfaces). */
export type ObjectParameter = Exclude<ActionParameter, { kind: 'value' }>;
export type TypeParameter = Extract<ObjectParameter, { typeId: string }>;
export type InterfaceParameter = Extract<ObjectParameter, { interfaceId: string }>;
export const isInterfaceParameter = (p: ActionParameter): p is InterfaceParameter => p.kind !== 'value' && 'interfaceId' in p;
export const isTypeParameter = (p: ActionParameter): p is TypeParameter => p.kind !== 'value' && 'typeId' in p;
export type RulesInput = ActionInputs[];

export function rulesDefinitionView(scope: Scope, row: ActionRow & { spec: RulesSpec }): ActionDefinition {
  const s=row.spec;
  return {ref:ref(scope,'action',row.action_id,versionLabel(row.version_no)),...(s.displayName?{displayName:s.displayName}:{}),input:{parameters:s.parameters},
    affectedTypes:Object.entries(s.typeVersions).map(([id,v])=>ref(scope,'object-type',id,v)),writableProperties:s.writableProperties??[],
    rules:s.rules,submissionCriteria:s.submissionCriteria,maxBatchItems:100,
    preconditionsDigest:digest(s.preconditions),policyVersion:row.policy_version,approval:'human',functionDigest:digest(s.rules),invariantsDigest:digest(s.invariants),externalEffects:'none',effects:s.effects??[],...(s.sections?.length?{sections:s.sections}:{}),...(s.writeback?{writeback:true}:{}),...(s.inlineEdits?{inlineEdits:true}:{}),compensation:null,
    timeoutSeconds:s.timeoutSeconds,separationOfDuties:s.invariants.includes('separation-of-duties'),proposalTtlSeconds:s.proposalTtlSeconds,approvalTtlSeconds:s.approvalTtlSeconds};
}
