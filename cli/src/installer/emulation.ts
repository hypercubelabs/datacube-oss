// Computer with Apple chip (or other arm64): The images of the compact profile are linux/amd64 and Docker emulated wheel (Rosetta).
// Emulated, everything gets slower and heavier than in the numbers measured in amd64:
//   - memory: in the first test on Mac, runtime-register (128 MB) was killed for lack of memory (out 137, without message);
//   - CPU and healthcheck: the notification gateway (0.25 CPU, healthcheck with 3 s) did not respond in time and Docker gave it as
//     Sick, stopping the facility.
// New packages solve this in datacube.sh (emulation_override) itself; for the packages already published, CLI adjusts the local copy of
// the package before running the script, in services/*.yaml: x3 memory limits (minimum 384 MB), CPU x4 (between 1 and 2),
// timeout of healthcheck x5 (minimum 15 s), start_period x3 (minimum 60 s) and retries x2 (minimum 12). Teto is not reserved. Once per package:
// marker .emulation (memory) and .emulacao-2 (CPU and healthcheck) in the composite folder. And login conference at the end of setup
// (cli/browser.sh), who tried once, with 10 seconds and without the right Host, and gave up with "did not become ready for sign-in", then sent
// the Host and trying for about 5 minutes.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LIMIT = /^( {4}(?:mem_limit|memswap_limit):[ \t]*)(\d+)([mMgG])[ \t]*$/gm;
const CPUS = /^( {4}cpus:[ \t]*)(\d+(?:\.\d+)?)[ \t]*$/gm;
const TIMEOUT = /^( {6}timeout:[ \t]*)(\d+)s[ \t]*$/gm;
const START = /^( {6}start_period:[ \t]*)(\d+)s[ \t]*$/gm;
const RETRIES = /^( {6}retries:[ \t]*)(\d+)[ \t]*$/gm;

/** Triple of each memory limit (minimum 384 MB) on the same line. */
export function raiseLimits(yaml: string): string {
  return yaml.replace(LIMIT, (_m, head: string, n: string, unit: string) => {
    const mib = Number(n) * (unit.toLowerCase() === 'g' ? 1024 : 1);
    return `${head}${Math.max(mib * 3, 384)}m`;
  });
}

const cpu = (n: number) => { const v = Math.min(Math.max(n * 4, 1), 2); return Number.isInteger(v) ? v.toFixed(1) : String(v); };

/** CPU and healthcheck deadlines off for emulation, on the same line. */
export function relaxHealth(yaml: string): string {
  return yaml
    .replace(CPUS, (_m, head: string, n: string) => `${head}${cpu(Number(n))}`)
    .replace(TIMEOUT, (_m, head: string, n: string) => `${head}${Math.max(Number(n) * 5, 15)}s`)
    .replace(START, (_m, head: string, n: string) => `${head}${Math.max(Number(n) * 3, 60)}s`)
    .replace(RETRIES, (_m, head: string, n: string) => `${head}${Math.max(Number(n) * 2, 12)}`);
}

const ONE_SHOT = /^  required=\$\((dc exec -T api node -e '.*?') ("\$[A-Z_]+")\) \|\| fail 'Datacube did not become ready for sign-in\.'$/m;

// Node's fetish ignores the Host header: the conference reached the gateway as "gateway:8080", outside of his host list,
// and it always took 403 (on Windows the conference is done by PowerShell and had no problem). Node's http respects Host.
const FETCH_STATE = /fetch\("http:\/\/gateway:8080\/auth\/state", \{headers:\{host:(.*?)\},signal:AbortSignal\.timeout\(\d+\)\}\)\.then\(.*?\)\.catch\(\(\)=>process\.exit\(1\)\)/;
const HTTP_STATE = 'const q=require("http").get({host:"gateway",port:8080,path:"/auth/state",headers:{host:HOST},timeout:30000},r=>{let b="";'
  + 'r.setEncoding("utf8");r.on("data",c=>b+=c);r.on("end",()=>{try{if(r.statusCode!==200)throw 0;const s=JSON.parse(b);'
  + 'if(typeof s.setupRequired!=="boolean")throw 0;process.stdout.write(String(s.setupRequired))}catch{process.exit(1)}})});'
  + 'q.on("timeout",()=>q.destroy());q.on("error",()=>process.exit(1))';

/** The login conference at once starts repeating every 10 seconds, up to 30 times (30 s per try), and sends the right Host. */
export function retrySignInCheck(sh: string): string {
  return retryOnce(sh).replace(FETCH_STATE, (_m, host: string) => HTTP_STATE.replace('HOST', host));
}

function retryOnce(sh: string): string {
  return sh.replace(ONE_SHOT, (_m, cmd: string, arg: string) => [
    '  # Logo depois de subir, a API e o login podem demorar a responder (muito mais com as imagens emuladas no chip Apple):',
    '  # tenta por até uns 5 minutos antes de desistir.',
    '  sign_in_try=0',
    `  until required=$(${cmd.replace('AbortSignal.timeout(10000)', 'AbortSignal.timeout(30000)')} ${arg}); do`,
    '    sign_in_try=$((sign_in_try + 1))',
    `    [ "$sign_in_try" -lt 30 ] || fail 'Datacube did not become ready for sign-in.'`,
    '    sleep 10',
    '  done',
  ].join('\n'));
}

/** Adjusts the open package to releaseDir when this computer is arm64 and the package script still does not do it alone. */
export function adaptReleaseForEmulation(releaseDir: string, arch: string = process.arch): boolean {
  if (arch !== 'arm64') return false;
  const compose = join(releaseDir, 'distribution', 'compose');
  const memory = join(compose, '.emulacao');
  const health = join(compose, '.emulacao-2');
  const script = join(releaseDir, 'distribution', 'cli', 'datacube.sh');
  if (!existsSync(join(compose, 'services'))) return false;
  try { if (readFileSync(script, 'utf8').includes('emulation_override')) return false; } catch { /* no script: follow */ }
  let changed = false;
  const browser = join(releaseDir, 'distribution', 'cli', 'browser.sh');
  if (existsSync(browser)) {
    const before = readFileSync(browser, 'utf8');
    const after = retrySignInCheck(before);
    if (after !== before) { writeFileSync(browser, after); changed = true; }
  }
  if (existsSync(memory) && existsSync(health)) return changed;
  const steps: ((y: string) => string)[] = [];
  if (!existsSync(memory)) steps.push(raiseLimits);
  if (!existsSync(health)) steps.push(relaxHealth);
  for (const name of readdirSync(join(compose, 'services'))) {
    if (!name.endsWith('.yaml')) continue;
    const file = join(compose, 'services', name);
    const before = readFileSync(file, 'utf8');
    const after = steps.reduce((y, step) => step(y), before);
    if (after !== before) writeFileSync(file, after);
  }
  if (!existsSync(memory)) writeFileSync(memory, 'Tetos de memória triplicados pela CLI (imagens amd64 emuladas neste computador arm64).\n');
  if (!existsSync(health)) writeFileSync(health, 'CPU e prazos do healthcheck folgados pela CLI (imagens amd64 emuladas neste computador arm64).\n');
  return true;
}
