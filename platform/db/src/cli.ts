// Use: node src/cli.ts migrate (DATACUBE_DATABASE_ADMIN_URL points to the migratory role)
import { migrate } from './migrate.ts';

const [command] = process.argv.slice(2);
if (command !== 'migrate') {
  console.error('uso: node src/cli.ts migrate');
  process.exit(64);
}
const url = process.env.DATACUBE_DATABASE_ADMIN_URL;
if (!url) {
  console.error('define DATACUBE_DATABASE_ADMIN_URL (migratory paper, never the role of application)');
  process.exit(64);
}
try {
  const { applied, skipped } = await migrate(url);
  console.log(`applied migrations: ${applied.length ? applied.join(', ') : 'nenhuma'}; already applied: ${skipped.length}`);
} catch (error) {
  console.error(`migration falhou: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
  process.exit(1);
}
