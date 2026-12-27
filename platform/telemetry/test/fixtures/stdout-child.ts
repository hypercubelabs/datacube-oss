// The child process of the SEC-11 test: prints secrets through all the exit paths. With NO_REDACTION=1 does not install
// anything (negative control: proves that the test sees the leak when the writing does not exist).
import { installStdioRedaction, registerSecretsFromEnvironment } from '../../src/index.ts';

if (process.env.NO_REDACTION !== '1') {
  registerSecretsFromEnvironment(process.env, () => undefined);
  installStdioRedaction();
}
const token = process.env.DATACUBE_API_TOKEN ?? '';
console.log(`debug: ${token}`);
console.error(`failed ${token}`);
process.stdout.write(`direto ${token}\n`);
process.stderr.write(Buffer.from(`buffer ${token}\n`));
console.log({ url: process.env.DATACUBE_DATABASE_URL });
console.log(`Authorization: Bearer ${process.env.SENTINEL_BEARER ?? ''}`);
