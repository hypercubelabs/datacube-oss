// Reading configuration secrets: the `NOME` environment variable or preferably the file pointed by `NOME_FILE`
// (secret mounted by Compose in /run/secrets, which does not appear in `docker inspect`).
import { readFileSync } from 'node:fs';

export type ReadFile = (path: string) => string;

/** Secret value `name`, no spaces on the tips; `undefined` if neither form is defined. */
export function readSecret(env: NodeJS.ProcessEnv, name: string, readFile: ReadFile = path => readFileSync(path, 'utf8')): string | undefined {
  const file = env[`${name}_FILE`];
  if (file) {
    // Unreadable and informed file is configuration error: does not fall silently to the variable.
    const value = readFile(file).trim();
    if (value) return value;
    throw new Error(`${name}_FILE points to an empty file`);
  }
  const direct = env[name]?.trim();
  return direct || undefined;
}

export function requireSecret(env: NodeJS.ProcessEnv, name: string, readFile?: ReadFile): string {
  const value = readSecret(env, name, readFile);
  if (!value) throw new Error(`set ${name} or ${name}_FILE`);
  return value;
}
