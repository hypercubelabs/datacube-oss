// DAT-248 / ADR-28 (5a): dispense KEY SHARE from the workspace line (Requirement.workspaceLock: 'none') reopens the race with
// the exclusion of workspace (orphaned content). Only account routes can: the runtime guard (withIdentity) refuses outside /v1/account, and
// this test locks the mentions to the field in a fixed list of files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Refusal } from '@datacube/contracts-ts';
import { accountRoute, withIdentity } from '../../src/auth.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const allowed: Record<string, string> = {
  'identity/src/service.ts': 'definição do campo e uso em resolve',
  'api/src/auth.ts': 'guarda de runtime: só rotas /v1/account',
  'api/src/modules/account.ts': 'rotas de conta, que não gravam no workspace ativo da sessão',
};
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'test' || name === 'dist') continue;
    const path = `${dir}${name}`;
    if (statSync(path).isDirectory()) walk(`${path}/`, out); else if (name.endsWith('.ts')) out.push(path);
  }
  return out;
}

test('workspaceLock only appears in the fixed list files', () => {
  const used = walk(root).filter(file => /\bworkspaceLock\b/.test(readFileSync(file, 'utf8'))).map(file => file.slice(root.length));
  assert.deepEqual(used.filter(f => !(f in allowed)), [], 'new use of workspaceLock out of the list: account routes only can dispense the lock');
  assert.deepEqual(Object.keys(allowed).filter(f => !used.includes(f)), [], 'list has file that no longer uses field: remove');
});

test('accountRoute accepts only route registered under /v1/account', () => {
  assert.equal(accountRoute({ routeOptions: { url: '/v1/account' } } as never), true);
  assert.equal(accountRoute({ routeOptions: { url: '/v1/account/workspaces/:id' } } as never), true);
  assert.equal(accountRoute({ routeOptions: { url: '/v1/accounts-x' } } as never), false);
  assert.equal(accountRoute({ routeOptions: { url: '/v1/queries' } } as never), false);
  assert.equal(accountRoute({ routeOptions: {} } as never), false);
  assert.equal(accountRoute({} as never), false);
});

test('withIdentity refuses workspaceLock "non" outside /v1/account with 500 internal_error, before opening the database', async () => {
  const requirement = { scope: 'read', callerKind: 'any', allowDelegation: false, workspaceLock: 'none' } as const;
  await assert.rejects(withIdentity({} as never, { routeOptions: { url: '/v1/queries' } } as never, requirement as never, async () => 'x'),
    (error: unknown) => error instanceof Refusal && error.status === 500 && error.code === 'internal_error' && error.details.length === 0);
});
