import { Refusal } from '@datacube/contracts-ts';
import type { ApiContext, ApiModule, ReadinessCheck } from '../module.ts';

async function runCheck(check: ReadinessCheck, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); });
  try {
    await Promise.race([check.check(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function ready(context: ApiContext): Promise<void> {
  const results = await Promise.allSettled(context.readiness.map(check => runCheck(check, context.readinessTimeoutMs ?? 2000)));
  // The reason for the failure (host, credentials, driver message) never leaves the API; the client only sees the Problem.
  if (results.some(result => result.status === 'rejected')) throw new Refusal(503, 'dependency_unavailable');
}

const health: ApiModule = {
  name: 'health',
  register(app, context) {
    // Liveness: the process responds. Do not consult dependencies.
    app.get('/healthz', async () => ({ status: 'ok' }));
    // Readiness: the dependencies declared respond within the deadline.
    app.get('/readyz', async () => {
      await ready(context);
      return { status: 'ready' };
    });
  },
};

export default health;
