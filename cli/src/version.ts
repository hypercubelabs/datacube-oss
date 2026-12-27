/**
 * * CLI version. In development this constant is worth, equal to that of package.json (conferred in the test). In
 * the bundle of release, the sbuild exchanges __DATACUBE_VERSION__ for the published package version (cli/build/bundle.mjs --version).
 */
declare const __DATACUBE_VERSION__: string | undefined;
export const CLI_VERSION: string = typeof __DATACUBE_VERSION__ === 'string' ? __DATACUBE_VERSION__ : '0.5.6';
export const CLI_USER_AGENT = `datacube-cli/${CLI_VERSION}`;
