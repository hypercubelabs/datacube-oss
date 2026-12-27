// node:test Reporter for the gate: joins the result of each test by SEC criterion (id F1-SEC-NN is in the name of the test, or in the name of the file) and writes
// a JSON in the requested destination (--test-reporter-destination). The one who sets up the gate report is distribution/ci/portao/relatorio.mjs.
const fromName = text => /F1-SEC-(\d{2})/.exec(text ?? '')?.[1];
const fromFile = file => /sec-(\d{2})/.exec(String(file ?? '').replace(/\\/g, '/').split('/').pop() ?? '')?.[1];

export default async function* reporter(source) {
  const tests = [];
  for await (const event of source) {
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const data = event.data;
    // Only the top level (file tests) and file failures; subtests and hooks do not enter.
    if (data.nesting > 0) continue;
    const failed = event.type === 'test:fail';
    const skipped = !failed && (data.skip !== undefined && data.skip !== false);
    const error = failed ? data.details?.error : undefined;
    const message = error ? String(error.cause?.message ?? error.message ?? error).split('\n')[0].slice(0, 400) : undefined;
    // `explicit`: criterion id is in the NOME of the test. A file that does not record any test appears as a "test" with the filename: it is not proof of anything (it only
    // counts if it failed, because then the file did not load).
    const explicit = fromName(data.name) !== undefined;
    const number = fromName(data.name) ?? fromFile(data.file);
    tests.push({
      name: data.name,
      file: data.file ? String(data.file).replace(/\\/g, '/').split('/').slice(-1)[0] : null,
      criterion: number ? `F1-SEC-${number}` : null,
      explicit,
      status: failed ? 'failed' : skipped ? 'skipped' : 'passed',
      durationMs: Math.round(data.details?.duration_ms ?? 0),
      ...(message ? { detail: message } : {}),
      ...(skipped && typeof data.skip === 'string' ? { detail: data.skip } : {}),
    });
  }
  yield `${JSON.stringify({ schema: 1, tests }, null, 2)}\n`;
}
