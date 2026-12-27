// DAT-287: The old local contract was replaced by the actual HTTP PostgreSQL test.
// Requires DATACUBE_TEST_PG_ADMIN_URL pointing to a disposable PostgreSQL of its own.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const test=fileURLToPath(new URL('../../platform/api/test/pg/query-snippets.test.ts',import.meta.url));
const result=spawnSync(process.execPath,['--test','--test-concurrency=1',test],{stdio:'inherit'});
if(result.error)throw result.error;
process.exit(result.status??1);
