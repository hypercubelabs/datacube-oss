import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
export async function resolve(specifier, context, next) {
  if (/\.(css|svg)(\?(raw|inline))?$/.test(specifier) || /\?raw$/.test(specifier)) return {url: 'data:text/javascript,export default ""', shortCircuit: true};
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url.startsWith('file:') && url.endsWith('.json')) return {format: 'module', source: 'export default ' + readFileSync(fileURLToPath(url), 'utf8'), shortCircuit: true};
  if (url.startsWith('file:') && url.endsWith('.js') && url.includes('/frontend/src/')) {
    const source = readFileSync(fileURLToPath(url), 'utf8').replaceAll('import.meta.env', '({DEV:false,PROD:true,BASE_URL:"/"})');
    return {format: 'module', source, shortCircuit: true};
  }
  return next(url, context);
}
