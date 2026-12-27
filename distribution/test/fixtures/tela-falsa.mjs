// DAT-170: cli/tela.mjs substitute for dev (DATACUBE_TELA_SCRIPT) mode tests. Post a minimum screen without `npm ci` or real build.
import { mkdirSync, writeFileSync } from 'node:fs';
const [, , , home] = process.argv;
mkdirSync(`${home}/tela`, { recursive: true });
writeFileSync(`${home}/tela/index.html`, '<!doctype html><title>tela de teste</title>');
