// Fixture of the "backward order triage" flow: the action "change the operational date of delivery" on the Delivery type of ontology (DAT-41 fixture).
// The person informs the delivery (the object id) and the new date; the action writes the property OPERACIONAL `operationalDate` and nothing else (the derivatives `delayDays` and
// `isLate` are recomputed by ontology; `promisedDate` is of origin and would only change by writeback, which does not exist here).
import type { ActionSpecInput } from './spec.ts';

export const deliveryDateActionId = 'alterar-data-entrega';

/** The script action. By default the approver may be the one who asked (the Approv product click); `separationOfDuties` turns on the four eyes. */
export function deliveryDateAction(options: { actionId?: string; separationOfDuties?: boolean } = {}): ActionSpecInput {
  return {
    actionId: options.actionId ?? deliveryDateActionId,
    input: {
      schemaVersion: 'v1',
      columns: [
        { name: 'delivery', type: 'string', nullable: false },
        { name: 'newDate', type: 'date', nullable: false },
      ],
    },
    step: { kind: 'set', target: { parameter: 'delivery', typeId: 'delivery' }, property: 'operationalDate', value: { parameter: 'newDate' } },
    ...(options.separationOfDuties ? { separationOfDuties: true } : {}),
  };
}
