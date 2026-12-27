// SeaweedFS STS (S3 port): AssumeRole with built-in session policy. REDUZ session policy allows what the role allows
// (intersection); it is the one that holds the credentials to a prefix. The answer is read by tags (the form is that of the Query
// protocol of AWS) and sensitive fields are recorded in the SEC-11 writing as soon as they arrive.
import { registerSecret } from '@datacube/telemetry';
import { signRequest } from './sigv4.ts';
import type { AwsCredentials } from './sigv4.ts';
import { xmlTag } from './s3.ts';

export interface AssumeRoleOptions {
  /** Origin of STS (in SeaweedFS, same as S3: http://seaweedfs:8333). */
  endpoint: string;
  region?: string;
  /** Caller credentials ( Gateway identity); the role must trust it. */
  credentials: AwsCredentials;
  roleArn: string;
  sessionName: string;
  /** Requested life in seconds (900 to 43200 on AWS). Server can reduce by its limit. */
  durationSeconds: number;
  /** Session policy (document IAM). */
  policy: object;
  timeoutMs?: number;
  now?: () => Date;
}

export interface TemporaryCredentials extends AwsCredentials {
  sessionToken: string;
  /** End of validity informed by STS: it is the truth (the server may have reduced the requested life). */
  expiration: Date;
}

/** As for the writing, keep a temporary secret beyond its validity. */
const secretFolgaMs = 10 * 60_000;

export class StsError extends Error {
  readonly status: number | null;
  readonly code: string;
  constructor(status: number | null, code: string) {
    super(`STS AssumeRole: ${status === null ? code : `${status} ${code}`}`);
    this.name = 'StsError';
    this.status = status;
    this.code = code;
  }
}

export async function assumeRole(options: AssumeRoleOptions): Promise<TemporaryCredentials> {
  if (!/^[\w+=,.@-]{2,64}$/.test(options.sessionName)) throw new RangeError('invalid session name');
  if (!Number.isInteger(options.durationSeconds) || options.durationSeconds < 900 || options.durationSeconds > 43_200) throw new RangeError('durationSeconds off 900..43200');
  const url = new URL(options.endpoint);
  url.pathname = '/';
  const form = new URLSearchParams({
    Action: 'AssumeRole',
    Version: '2011-06-15',
    RoleArn: options.roleArn,
    RoleSessionName: options.sessionName,
    DurationSeconds: String(options.durationSeconds),
    Policy: JSON.stringify(options.policy),
  });
  const body = new TextEncoder().encode(form.toString());
  const headers = signRequest({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
    body,
    service: 'sts',
    region: options.region ?? 'us-east-1',
    credentials: options.credentials,
    now: (options.now ?? (() => new Date()))(),
  });
  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(options.timeoutMs ?? 15_000), redirect: 'error' });
  } catch (error) {
    throw new StsError(null, error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? 'Timeout' : 'Network');
  }
  const xml = await response.text();
  if (!response.ok) throw new StsError(response.status, xmlTag(xml, 'Code') ?? 'Error');
  const accessKeyId = xmlTag(xml, 'AccessKeyId');
  const secretAccessKey = xmlTag(xml, 'SecretAccessKey');
  const sessionToken = xmlTag(xml, 'SessionToken');
  const expirationText = xmlTag(xml, 'Expiration');
  const expiration = expirationText ? new Date(expirationText) : null;
  if (!accessKeyId || !secretAccessKey || !sessionToken || !expiration || Number.isNaN(expiration.getTime())) throw new StsError(response.status, 'MalformedResponse');
  // Temporary credentials: the writing a guard only until validity (an additional break for what is still on log), not forever.
  const ttlMs = Math.max(0, expiration.getTime() - Date.now()) + secretFolgaMs;
  // Closed failure: if the writing cannot register (record on hard limit), the credentials do not leave here, because it would not be written.
  if (!registerSecret(secretAccessKey, { ttlMs }) || !registerSecret(sessionToken, { ttlMs })) throw new StsError(null, 'RedactionRegistryFull');
  return { accessKeyId, secretAccessKey, sessionToken, expiration };
}
