import Fastify from 'fastify';
import { modules } from '../../../api/src/modules.ts';

export function openapiPath(url) {
  return url.replaceAll('::', '\u0000').replace(/:([A-Za-z_][A-Za-z0-9_]*)(?:\([^)]*\))?/g, '{$1}').replaceAll('\u0000', ':');
}

/** Register the API modules without listening on a port, calling handlers or models, or accessing the database. */
export async function registeredHandlers(moduleNames, extra) {
  const app = Fastify();
  const handlers = [];
  let owner;
  app.addHook('onRoute', route => {
    for (const method of [].concat(route.method)) {
      if (method !== 'HEAD') handlers.push({ method, path: openapiPath(route.url), handler: route.handler, module: owner });
    }
  });
  const selected = modules.filter(module => moduleNames.includes(module.name));
  if (selected.length !== moduleNames.length) throw new Error('Pilot module missing from the API module registry');
  try {
    // Same sequence/encapsulation of buildApp; no execution context.
    for (const module of selected) app.register(async instance => {
      owner = module.name;
      await module.register(instance, { readiness: [] });
    });
    if (extra) app.register(extra);
    await app.ready();
    return handlers;
  } finally { await app.close(); }
}
