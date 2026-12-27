// DAT-272 (SET-03) Settings › Workspace admin › Development, as in the reference: "Git URL allow list permission" and "Git URL allow list".
// restrict_all: clone, pull, swap and create branch, reset, commit and push only in a repository whose URL starts with a list prefix;
// restrict_write: Only commit and push are restricted. The comparison is prefix, without case-differentiating and without joker. It goes for Git
// folders and for Git code that a job searches at the beginning of execution. The refusal occurs before any connection with the provider.
import { Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { workspaceOption } from '@datacube/settings';

export const gitUrlAllowed = (list: readonly string[], url: string) => { const target = url.toLowerCase(); return list.some(prefix => target.startsWith(prefix.toLowerCase())); };

export async function assertGitUrlAllowed(s: TenantSession, workspaceId: string, url: URL, operation: 'read' | 'write'): Promise<void> {
  const mode = await workspaceOption(s, workspaceId, 'gitUrlAllowlistPermission');
  if (mode === 'disabled' || (mode === 'restrict_write' && operation === 'read')) return;
  if (gitUrlAllowed(await workspaceOption(s, workspaceId, 'gitUrlAllowlist'), url.href)) return;
  throw new Refusal(403, 'forbidden', [{ field: 'url', reason: 'denied' }], {
    message: operation === 'write'
      ? 'Commit & Push to this repository is not allowed: its URL is not in the workspace Git URL allow list (Settings › Development).'
      : 'This repository is not allowed: its URL is not in the workspace Git URL allow list (Settings › Development).',
  });
}
