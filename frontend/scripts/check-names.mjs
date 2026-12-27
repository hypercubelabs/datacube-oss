// A syntax check can miss undefined names such as deleted variables and missing imports (DAT-357).
// Use the TypeScript installation in platform/ to report only unresolved names in the UI JavaScript.
import {existsSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const platform = new URL('../../platform/', import.meta.url);
if (!existsSync(new URL('node_modules/typescript/package.json', platform))) {
  console.log('Skipped the undefined name check. Run "npm ci --ignore-scripts" in platform/ and try again.');
  process.exit(0);
}
const ts = createRequire(new URL('package.json', platform))('typescript');
const CODES = new Set([2304, 2552, 18004]);
const root = fileURLToPath(new URL('../src/', import.meta.url));
const files = readdirSync(root, {recursive: true}).filter(name => name.endsWith('.js')).map(name => root + name);
const program = ts.createProgram(files, {allowJs: true, checkJs: true, noEmit: true, skipLibCheck: true, types: [], target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ['lib.esnext.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts']});
const found = program.getSourceFiles().filter(file => file.fileName.startsWith(root.replaceAll('\\', '/'))).flatMap(file => program.getSemanticDiagnostics(file)).filter(d => CODES.has(d.code));
for (const d of found) console.error(`${d.file.fileName.slice(root.length)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
if (found.length) process.exit(1);
console.log(`No undefined names found in ${files.length} modules.`);
