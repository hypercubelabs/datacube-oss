import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
export const f2SecretNames = ["secret_key","runtime_signing_key","system_password","system_database_url","dex_config","f2_initialized","platform_env"];
// Fixture exclusively of orchestration tests; it is not included in the product.
export function dexFixture(port = 8470) { return { issuer: 'http://127.0.0.1:' + port + '/dex', staticClients: [{ id:'datacube-web', redirectURIs:[] }, { id:'datacube-bootstrap', redirectURIs:[] }], staticPasswords:[] }; }
export function setupFixture(home) { mkdirSync(home + '/secrets', { recursive:true }); writeFileSync(home + '/secrets/dex_config', JSON.stringify(dexFixture()), { mode:0o444 }); }

export function dexDatabaseFixture(directory) { mkdirSync(directory, { recursive:true }); const db = new DatabaseSync(directory + '/dex.db'); db.exec('CREATE TABLE IF NOT EXISTS keys (id TEXT PRIMARY KEY)'); db.close(); }
