import type { DecideOptions } from '@datacube/policy';
import { readFileSync } from 'node:fs';
import type { Database } from '@datacube/db';
import type { IdentityService } from '@datacube/identity';
import { createDexAdmin } from './dex-admin.ts';
import { createBrowserStore } from './browser-store.ts';
import { createBrowserAuth } from './browser-auth.ts';
import { createLocalMfa } from './local-mfa.ts';
import type { MfaCipher } from './local-mfa.ts';

/** Only enabled by local profile. Migration occurs after migrations/IdP ready, before accepting traffic. */
/** `mfaCipher`: Authenticator secret cipher (installer vault key); without it the local MFA responds unavailable. */
export function browserAuthFromEnvironment(env: NodeJS.ProcessEnv, db: Database, identity: IdentityService, policy?: DecideOptions, mfaCipher?: MfaCipher) {
  if (!env.DATACUBE_BROWSER_ORIGIN) return undefined;
  const dex = createDexAdmin();
  const store = createBrowserStore(db, dex, identity, {policy});
  const runtime = createBrowserAuth({ origin: env.DATACUBE_BROWSER_ORIGIN, identity, store, mfa: createLocalMfa(db, identity, mfaCipher),
    ticket: () => JSON.parse(readFileSync('/run/secrets/browser_setup_ticket', 'utf8')) });
  let initialized = false;
  return {
    ...runtime,
    async initialize() {
      if (initialized) return;
      const legacy = JSON.parse(readFileSync('/run/secrets/idp_legacy_users', 'utf8'));
      if (!Array.isArray(legacy)) throw new Error('invalid identity migration');
      await store.migrate(legacy.map(p => ({ email: p.email, username: p.username, userId: p.userID, hash: Buffer.from(p.hash) })));
      initialized = true;
    },
    close() { dex.close(); },
  };
}
