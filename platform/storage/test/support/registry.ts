// Fills the temporary writing secrets record (SEC-11) to the hard limit, with values that do not collide with anything.
import { hasTemporaryRoom, maxTemporarySecrets, registerSecret } from '@datacube/telemetry';

export function fillTemporaryRegistry(): void {
  for (let i = 0; i < maxTemporarySecrets; i += 1) registerSecret(`enchimento-${String(i).padStart(7, '0')}`, { ttlMs: 600_000 });
  if (hasTemporaryRoom(1)) throw new Error('The record should be full');
}
