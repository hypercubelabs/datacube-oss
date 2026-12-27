// Browser session of this request (DAT-248, ADR-28 slice 4).
// BFF (installation/browser-auth) runs in the same API process: the session choice travels in memory, linked to
// the request object, and never header. Therefore an external client cannot forge it: no header, body or query reads it.
// `resolve` also confers active membership on that workspace; the value only chooses between workspaces that the person already has.
import type { TenantSession } from '@datacube/db';

/** Called by `resolve` when the session choice no longer has active membership and the default rule assumed: BFF clears the choice and audits. */
export type SessionWorkspaceDropped = (session: TenantSession, from: string, to: string, subjectId: string) => Promise<void>;
export interface BrowserSessionContext { workspaceId: string | null; onDropped?: SessionWorkspaceDropped }

const bound = new WeakMap<object, BrowserSessionContext>();

/** Only BFF, after validating the browser session (cookie + CSRF), connects the session to the request. `workspaceId` null: login without choice yet. */
export function bindBrowserSession(request: object, context: BrowserSessionContext): void {
  bound.set(request, context);
}

/** Browser session of this request; null when the call did not come from a browser session (Bearer, API token, CLI). */
export const browserSessionOf = (request: object): BrowserSessionContext | null => bound.get(request) ?? null;
