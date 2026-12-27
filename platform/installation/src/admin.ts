// Only by local CLI (stdin), never public endpoint. First administrator authenticated in Dex.
import { readFileSync } from 'node:fs';
import { createDatabase } from '@datacube/db';
import { createIdentityService, defaultWorkspaceId } from '@datacube/identity';
import { requireSecret } from './secrets.ts';
import { publishPolicy } from '@datacube/policy';
import { provisionFirstAdmin } from './first-admin.ts';
import { browserLogin } from './bootstrap-login.ts';

const db = createDatabase({ connectionString: requireSecret(process.env, 'DATACUBE_DATABASE_URL') });
try {
  let raw = '';
  const dex = JSON.parse(readFileSync('/run/secrets/dex_config', 'utf8'));
  const identity = createIdentityService({ config: { issuer: dex.issuer, audience: 'datacube-api', jwksUri: `http://idp:5556${new URL(dex.issuer).pathname}/keys`, allowInsecureHttp: true, defaultTenantId: 'installation', defaultWorkspaceId, scopes: { read: null, internal: null } } });
  if (process.argv[2] === '--browser') raw = await browserLogin(dex.issuer, identity);
  else for await (const chunk of process.stdin) { raw += chunk; if (Buffer.byteLength(raw) > 8192) throw new Error(); }
  const policyInput = process.argv[2] === 'policy' ? JSON.parse(raw) : process.argv[2] === 'policy-browser' ? { rule: JSON.parse(raw), token: await browserLogin(dex.issuer, identity) } : null;
  const token = await identity.verify(`Bearer ${policyInput ? policyInput.token : raw.trim()}`);
  // The local IdP does not issue tenant/workspace/act. Do not accept delegated context or other workspace.
  if (token.actor || (token.tenantId && token.tenantId !== 'installation') || (token.workspaceId && token.workspaceId !== defaultWorkspaceId)) throw new Error();
  await db.withTenant('installation', async session => {
    if (policyInput) {
      const resolved = await identity.resolve(session, token, { scope: 'read', callerKind: 'any', allowDelegation: false });
      if (resolved.principal.subjectKind !== 'human' || !resolved.principal.groups.includes('admin') || policyInput.rule?.workspaceId !== defaultWorkspaceId) throw new Error();
      await publishPolicy(session, { actor: resolved.principal, requestId: 'installation-policy' }, policyInput.rule);
      return;
    }
    await provisionFirstAdmin(session, token);
  }, { subject: token.subject });
  console.log(policyInput ? 'Política publicada com auditoria.' : 'Primeiro administrador registrado. Entre novamente no Datacube.');
} catch { console.error('admin refused: invalid/expired token or first already provided administrator'); process.exitCode = 1; }
finally { await db.close(); }
