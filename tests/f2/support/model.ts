// Runner's SINTETIC model (`modelo-sintetico` complement compose/gate/f2.yaml service): a llama.cpp format chat completions server that responds routed,
// counts calls and saves the last body received. There is no real key or external network: it is Tess's "synthetic destination" at the gate.
// Outside the runner (local test) the address comes from F2_MODEL_CONTROL.
const base = (): string => (process.env.F2_MODEL_CONTROL ?? 'http://modelo-sintetico:8080').replace(/\/+$/, '');

export interface ModelObserved { calls: number; bytes: number; lastBody: string; usageOmitted: boolean }
export type ScriptedReply = string | Record<string, unknown>;

async function send(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
  const response = await fetch(`${base()}${path}`, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`synthetic model answered ${response.status} in ${path}`);
  return response.json();
}

export const modelControl = {
  /** Zera accountants and the script. */
  reset: (): Promise<unknown> => send('POST', '/__f2/reset', {}),
  /** Answers in order; finishing the script the model cites all sources of context. */
  script: (replies: ScriptedReply[], options: { omitUsage?: boolean } = {}): Promise<unknown> => send('POST', '/__f2/script', { replies, omitUsage: options.omitUsage === true }),
  observed: (): Promise<ModelObserved> => send('GET', '/__f2/observed'),
};
