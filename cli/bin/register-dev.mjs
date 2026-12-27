// Development mode: Without build, Node 24 runs TypeScript (type stripping) source code.
// Node does not remove file types within node_modules, so the @datacube/sdk package is resolved directly
// to ../sdk/src/index.ts (outside node_modules). In the distributed package this is not used: the bin points to dist/.
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const sdkSource = pathToFileURL(fileURLToPath(new URL('../../sdk/src/index.ts', import.meta.url))).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@datacube/sdk') return { url: sdkSource, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
