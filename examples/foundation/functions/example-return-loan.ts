// Example function: receives a loan and returns the list of changes that mark it as returned.
// Function only calculates; the action that calls after approval applies the changes.
interface LoanObject { objectId: string; properties: Record<string, unknown> }

export function returnLoan(loan: LoanObject) {
  return [{ op: 'modifyObject', typeId: 'example-loan', objectId: loan.objectId, properties: { loan_status: { type: 'string', value: 'Returned' } } }];
}
