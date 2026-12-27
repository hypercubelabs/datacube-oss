// Gate preparation: generates, for ESTA round, the test emitter key (private stays in the state folder; Only the public JWKS goes to the shared folder with the
// idp-teste service) and the master key of the secret vault (which the API reads through the Compose add-on). The vault key lives in a volume to PARTE, which the
// idp-teste does not mount, with 0600 mode and owner the API user (1000). None of this exists before or after the gate. Results of a previous
// round (Lite and Suite Roadmap, a --keep or a dead gate) are deleted here: they cannot enter the report of this.
import { randomBytes } from 'node:crypto';
import { chmodSync, chownSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../support/config.ts';
import { Issuer, generateKey } from '../support/issuer.ts';
import { sharedDir, vaultDir } from '../support/execution.ts';

export function prepare(): void {
  const cfg = config();
  rmSync(join(cfg.stateDir, 'lite'), { recursive: true, force: true });
  rmSync(join(cfg.stateDir, 'suite.json'), { force: true });
  const shared = sharedDir();
  mkdirSync(shared, { recursive: true });
  new Issuer(generateKey(`k-f1-${cfg.round}`)).save(cfg.stateDir, shared);
  const vault = vaultDir();
  mkdirSync(vault, { recursive: true });
  const keyFile = join(vault, 'secret-key');
  writeFileSync(keyFile, `${randomBytes(32).toString('base64')}\n`, { mode: 0o600 });
  chmodSync(keyFile, 0o600);
  // The API runs like 1000:1000; this container runs as root (Docker socket). Outside the container (local test) the chown does not apply.
  try { chownSync(keyFile, 1000, 1000); } catch { /* local test, no root */ }
  console.log(`Test keys of this round (${cfg.round}) generated.`);
}
