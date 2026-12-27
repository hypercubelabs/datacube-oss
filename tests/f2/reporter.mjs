// node:test Reporter of the F2 gate: joins the result of each test by criterion (id F2-SEC-NN or F2-FLUXO-NN is in the name of the test, or in the name of the file)
// and writes a JSON at the requested destination (--test-reporter-destination). The gate report is set up by distribution/ci/portao/relatorio.mjs (--phase f2).
const idPattern = /F2-(SEC|FLUXO)-(\d{2})/;
const fromName = text => { const m = idPattern.exec(text ?? ''); return m ? `F2-${m[1]}-${m[2]}` : undefined; };
const fromFile = file => { const m = /^(sec|fluxo)-(\d{2})/.exec(String(file ?? '').replace(/\/g, '/').split('/').pop() ?? ''); return m ? `F2-${m[1].toUpperCase()}-${m[2]}` : undefined; };

export default async function* reporter(source) {
  const tests = [];
  for await (const event of source) {
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const data = event.data;
    if (data.nesting > 0) continue;
    const failed = event.type === 'test:fail';
    const skipped = !failed && (data.skip !== undefined && data.skip !== false);
    const error = failed ? data.details?.error : undefined;
    const message = error ? String(error.cause?.message ?? error.message ?? error).split('\n')[0].slice(0, 400) : undefined;
    const explicit = fromName(data.name) !== undefined;
    tests.push({
      name: data.name,
      file: data.file ? String(data.file).replace(/\/g, '/').split('/').slice(-1)[0] : null,
      criterion: fromName(data.name) ?? fromFile(data.file) ?? null,
      explicit,
      status: failed ? 'failed' : skipped ? 'skipped' : 'passed',
      durationMs: Math.round(data.details?.duration_ms ?? 0),
      ...(message ? { detail: message } : {}),
      ...(skipped && typeof data.skip === 'string' ? { detail: data.skip } : {}),
    });
  }
  yield `${JSON.stringify({ schema: 1, tests }, null, 2)}\n`;
}
