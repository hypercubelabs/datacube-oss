// Runtime worker node-22 (DAT-110/DAT-120): runs a published JavaScript function (TypeScript has already been compiled by the server when publishing the version) and
// returns the result by the same worker.py protocol, for the dispatcher and proxy treat the two runtimes equal.
//
// Drives the container that the dispatcher rises: without network, read-only rootfs, only /tmp (tmpfs without exec) recordable, without capabilities, common user,
// memory limits, processes and time. Two processes, as in Python: SUPERVISOR (this, the container init's son) reads the job and passes it to a FILHO that runs the function
// with the V8 heap limited; when the child dies, who says why is the supervisor: exhausted heap (V8 abortion) or kernel death with the cgroup oom_kill
// counter rising = memory (14); CPU time of the child above `limits.cpuSeconds` (read /proc) = CPU (15). None of this turns infrastructure failure.
//
// Protocol (nothing comes from the final client; the dispatcher assembles everything from the ExecutionSpec and the body published):
//   input (stdin once): the size N in decimal, line breaking and exactly N bytes of JSON: {"v":1,"source":"<module ES>","entrypoint":"main",
//            "parameters":{nome:TypedValue}, "secrets":{}, "limits":{"cpuSeconds":N,"outputBytes":N,"memoryBytes":N,...}}
//   output (stdout): the line {"v":1,"ok":true,"result":<JSON>,"files":[]}; what the function prints goes to stderr (discarded by dispatcher).
//   code: 0 ok · 10 function error · 11 too big result · 12 invalid job · 14 exhausted memory · 15 exhausted CPU
// The function exported `entrypoint` receives (parameters, secrets) with the TypedValue already converted: text, integer (number, or text above 2^53), decimal
// and double as text and number, boolean, date and instant as text ISO, null. It can be asynchronous. The result needs to be JSON.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MAX_STDIN = 1 << 20;
const EXIT = { ok: 0, user: 10, output: 11, job: 12, memory: 14, cpu: 15 };
const OOM_FILES = ['/sys/fs/cgroup/memory.events', '/sys/fs/cgroup/memory/memory.oom_control'];
const CLOCK_TICKS = 100;

/** Reads exactly the `<N>\n` + N bytes frame of the default input, without depending on EOF. */
function readFrame(stream) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0), size = null;
    const done = (error, value) => { stream.removeAllListeners('data'); stream.removeAllListeners('end'); stream.pause(); error ? reject(error) : resolve(value); };
    stream.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (size === null) {
        const eol = buffer.indexOf(0x0a);
        if (eol < 0) { if (buffer.length > 16) done(new Error('invalid header')); return; }
        size = Number(buffer.subarray(0, eol).toString('latin1'));
        buffer = buffer.subarray(eol + 1);
        if (!Number.isSafeInteger(size) || size < 2 || size > MAX_STDIN) return done(new Error('Invalid job size'));
      }
      if (buffer.length >= size) done(null, buffer.subarray(0, size));
    });
    stream.on('end', () => done(new Error('entrada truncada')));
  });
}

function oomKills() {
  for (const path of OOM_FILES) {
    try {
      for (const line of readFileSync(path, 'utf8').split('\n')) {
        const [name, value] = line.split(' ');
        if (name === 'oom_kill') return Number(value);
      }
    } catch { /* next cgroup format */ }
  }
  return null;
}

/** CPU time (user + system) of the process, in seconds, read from /proc/<pid>/stat; null if the process has already left. */
function cpuSeconds(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'latin1');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return (Number(fields[11]) + Number(fields[12])) / CLOCK_TICKS;
  } catch { return null; }
}

function validJob(job) {
  const limits = job?.limits;
  const positive = value => Number.isSafeInteger(value) && value > 0;
  return job?.v === 1 && typeof job.source === 'string' && typeof job.entrypoint === 'string' && /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/.test(job.entrypoint)
    && job.parameters !== null && typeof job.parameters === 'object' && !Array.isArray(job.parameters) && job.secrets !== null && typeof job.secrets === 'object'
    && limits && positive(limits.cpuSeconds) && positive(limits.outputBytes) && positive(limits.memoryBytes);
}

async function supervise() {
  let job;
  try {
    job = JSON.parse((await readFrame(process.stdin)).toString('utf8'));
    if (!validJob(job)) throw new Error('invalid job');
  } catch {
    process.stderr.write('job inválido\n');
    return EXIT.job;
  }
  // V8 Heap below container limit (the rest is from supervisor, native code and buffers): the burst becomes V8 abortion, with exact cause.
  const heapMb = Math.max(16, Math.floor(job.limits.memoryBytes * 0.6 / (1024 * 1024)) - 48);
  const oomBefore = oomKills();
  const child = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, '--disallow-code-generation-from-strings', fileURLToPath(import.meta.url), '--child'], { stdio: ['pipe', 2, 2, 'pipe'] });
  let output = Buffer.alloc(0), overflow = false, cpuExceeded = false;
  const usage = {cpuMillis:0, maxProcessResidentBytes:0};
  const sampleUsage = () => {
    const cpu = cpuSeconds(child.pid);
    if (cpu !== null) usage.cpuMillis = Math.max(usage.cpuMillis, Math.ceil(cpu * 1000));
    try {
      const status = readFileSync('/proc/' + child.pid + '/status', 'utf8');
      const peak = /^VmHWM:\s+(\d+) kB$/m.exec(status);
      if (peak) usage.maxProcessResidentBytes = Math.max(usage.maxProcessResidentBytes, Number(peak[1]) * 1024);
    } catch { /* Case closed */ }
  };
  const limit = job.limits.outputBytes;
  child.stdio[3].on('data', chunk => {
    sampleUsage();
    if (overflow) return;
    output = Buffer.concat([output, chunk]);
    if (output.length > limit + 64) { overflow = true; child.kill('SIGKILL'); }
  });
  const timer = setInterval(() => {
    sampleUsage();
    const used = cpuSeconds(child.pid);
    if (used !== null && used > job.limits.cpuSeconds) { cpuExceeded = true; child.kill('SIGKILL'); }
  }, 100);
  const payload = JSON.stringify({ source: job.source, entrypoint: job.entrypoint, parameters: job.parameters, secrets: job.secrets });
  child.stdin.on('error', () => {});
  child.stdin.end(`${Buffer.byteLength(payload)}\n${payload}`);
  const [code, signal] = await new Promise(resolve => child.on('exit', (exitCode, exitSignal) => resolve([exitCode, exitSignal])));
  clearInterval(timer);
  await new Promise(resolve => setImmediate(resolve));
  if (overflow) return EXIT.output;
  if (cpuExceeded) return EXIT.cpu;
  const oomAfter = oomKills();
  // V8 without heap abort (SIGABRT, 134); the kernel kills with SIGKILL and the cgroup counter rises.
  if (signal === 'SIGABRT' || code === 134 || (signal === 'SIGKILL' && oomBefore !== null && oomAfter !== null && oomAfter > oomBefore)) return EXIT.memory;
  if (code !== 0) return EXIT.user;
  let result;
  try { result = JSON.parse(output.toString('utf8')); } catch { return EXIT.user; }
  if (result.value?.format === 'datacube.function.v1') result.value.usage = usage;
  const line = JSON.stringify({ v: 1, ok: true, result: result.value, files: [] });
  if (Buffer.byteLength(line) > limit + 64) return EXIT.output;
  await new Promise(resolve => process.stdout.write(line + '\n', resolve));
  return EXIT.ok;
}

/** TypedValue of the contract v1 -> JavaScript value. */
function typed(item) {
  switch (item?.type) {
    case 'string': case 'decimal': case 'timestamp': case 'date': case 'geometry': return item.value;
    case 'integer': { const n = Number(item.value); return Number.isSafeInteger(n) ? n : item.value; }
    case 'double': return Number(item.value);
    case 'boolean': return item.value === true;
    case 'binary': return Buffer.from(item.value, 'base64');
    case 'null': return null;
    default: throw new TypeError('unknown type');
  }
}

async function runChild() {
  // print/console.log of the function cannot appear to be out of protocol: the child's descriptor 1 is already the container stderr.
  let job;
  try { job = JSON.parse((await readFrame(process.stdin)).toString('utf8')); } catch { return EXIT.job; }
  try {
    const parameters = Object.fromEntries(Object.entries(job.parameters).map(([name, item]) => [name, typed(item)]));
    const secrets = Object.fromEntries(Object.entries(job.secrets).filter(([, value]) => typeof value === 'string'));
    const module = await import('data:text/javascript;base64,' + Buffer.from(job.source, 'utf8').toString('base64'));
    const fn = module[job.entrypoint];
    if (typeof fn !== 'function') { process.stderr.write('entrypoint ausente\n'); return EXIT.user; }
    const value = await fn(parameters, secrets);
    const text = JSON.stringify({ value: value === undefined ? null : value });
    await new Promise((resolve, reject) => {
      const { createWriteStream } = process.getBuiltinModule('node:fs');
      const pipe = createWriteStream(null, { fd: 3 });
      pipe.on('error', reject);
      pipe.end(text, resolve);
    });
    return EXIT.ok;
  } catch (error) {
    process.stderr.write(`${error?.name ?? typeof error}\n`);
    return EXIT.user;
  }
}

const exitCode = process.argv.includes('--child') ? await runChild() : await supervise();
process.exit(exitCode);
