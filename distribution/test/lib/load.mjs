// Reading distribution files for the tests: profile, image lock and Compose services.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export const distribution = fileURLToPath(new URL('../../', import.meta.url));
export const repository = fileURLToPath(new URL('../../../', import.meta.url));

export const read = (relative, base = distribution) => readFileSync(`${base}${relative}`, 'utf8');
export const profile = () => JSON.parse(read('profiles/compact.json'));
export const lock = () => JSON.parse(read('lock/images.lock.json'));

/** Services of all services/*.yaml files, with the name of the source file. */
export function composeServices() {
  const services = {};
  for (const file of readdirSync(`${distribution}compose/services`).filter(name => name.endsWith('.yaml')).sort()) {
    const document = parse(read(`compose/services/${file}`));
    for (const [name, service] of Object.entries(document.services ?? {})) {
      if (services[name]) throw new Error(`${name} service repeated in ${file}`);
      services[name] = { ...service, __file: file };
    }
  }
  return services;
}

export function composeDocuments() {
  return readdirSync(`${distribution}compose/services`).filter(name => name.endsWith('.yaml')).sort()
    .map(file => ({ file, document: parse(read(`compose/services/${file}`)) }));
}

/** "768m" -> 768; "2g" -> 2048. */
export function toMib(limit) {
  const match = /^(\d+)([mg])$/i.exec(String(limit));
  if (!match) throw new Error(`invalid memory limit: ${limit}`);
  return Number(match[1]) * (match[2].toLowerCase() === 'g' ? 1024 : 1);
}
