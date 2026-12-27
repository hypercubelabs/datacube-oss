// Rules of protocol of ontology, in pure functions. They are the actual implementation (operational writing calls these functions) and
// tests confront them with ObjectWrite and RevisionWrite vectors of contracts/fixtures/protocols.json: the same entry needs to
// give the same verdict and the same oracle code.
export interface Verdict<C extends string> {
  accepted: boolean;
  code: C;
}

export type ObjectWriteCode = 'accepted' | 'field_ownership';

/**
 * * Who can write each property: `operational` accepts local transaction; `source` only changes by writeback intent (never by
 * local writing); `derived` is never written, only reputable.
 */
export function objectWrite(input: { owner: 'source' | 'operational' | 'derived'; mode: 'local' | 'writeback' }): Verdict<ObjectWriteCode> {
  const allowed = (input.owner === 'operational' && input.mode === 'local') || (input.owner === 'source' && input.mode === 'writeback');
  return allowed ? { accepted: true, code: 'accepted' } : { accepted: false, code: 'field_ownership' };
}

export type RevisionWriteCode = 'accepted' | 'revision_conflict';

/** If-Match: Writing only applies to the review that the client read. */
export function revisionWrite(input: { ifMatch: string; currentRevision: string }): Verdict<RevisionWriteCode> {
  return input.ifMatch === input.currentRevision ? { accepted: true, code: 'accepted' } : { accepted: false, code: 'revision_conflict' };
}
