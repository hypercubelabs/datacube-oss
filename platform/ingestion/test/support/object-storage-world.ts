// Support of Object storage (DAT-145) tests: local disposable MinIO (DATACUBE_TEST_MINIO_* variables) and the real worker.py function, with the
// gateway tunnel replaced by a direct link to MinIO (the Unix gateway socket does not exist in Windows). Nothing here is production code.
export interface MinioTarget { port: number; user: string; password: string; bucket: string }
export function minioTarget(): MinioTarget | null {
    const port = Number(process.env.DATACUBE_TEST_MINIO_PORT ?? 0), user = process.env.DATACUBE_TEST_MINIO_USER, password = process.env.DATACUBE_TEST_MINIO_PASSWORD;
    return port && user && password ? { port, user, password, bucket: process.env.DATACUBE_TEST_MINIO_BUCKET ?? 'dados-exemplo' } : null;
}
/** Source of function with tunnel replaced by direct link to MinIO. */
export function directSource(source: string): string {
    return source.replace('def tunnel(config, token):', `def tunnel(config, token):\n    return socket.create_connection((${JSON.stringify(process.env.DATACUBE_TEST_MINIO_HOST ?? '127.0.0.1')}, config['port']), 10)\n\n\ndef _real_tunnel(config, token):`);
}
/**
 * * The sandbox of this test: performs the same function (job source, with tunnel swapped) in a local Python interpreter without worker.py (using Unix-only `resource`, and in
 * a container costs tens of seconds in this PC). The worker envelope is checked separately; Here are the dispatcher, the politics, the vault, the database and the MinIO.
 */
import { spawn } from 'node:child_process';
import { digest } from '../../../contracts-ts/src/index.ts';
export function functionSandbox(python: string) {
    return async (args: { job: { source: string; parameters: Record<string, { value: unknown }>; secrets: Record<string, string> } }) => {
        const started = Date.now(), parameters = Object.fromEntries(Object.entries(args.job.parameters).map(([k, v]) => [k, v.value]));
        const runner = 'import sys, json\nd = json.load(sys.stdin)\nns = {"__name__": "fn"}\nexec(compile(d["source"], "fn", "exec"), ns)\nsys.stdout.write(json.dumps(ns["main"](d["parameters"], d["secrets"])))\n';
        const child = spawn(python, ['-I', '-B', '-c', runner], { stdio: ['pipe', 'pipe', 'ignore'] }), chunks: Buffer[] = [];
        child.stdout.on('data', c => chunks.push(c as Buffer));
        child.stdin.end(JSON.stringify({ source: directSource(args.job.source), parameters, secrets: args.job.secrets }));
        const code = await new Promise<number | null>(resolve => child.on('close', resolve));
        if (code !== 0)
            return { outcome: 'user_error' as const, exitCode: code ?? 137, durationMs: Date.now() - started };
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        return { outcome: 'ok' as const, exitCode: 0, durationMs: Date.now() - started, value, files: [] as never[], resultDigest: digest(value) };
    };
}
/** Reads a MinIO object by the actual function (even the "fetch" path), without the service: returns the bytes. */
export async function readObject(python: string, target: MinioTarget, key: string): Promise<Buffer> {
    const { objectStorageFunctionSource } = await import('../../src/generated/object-storage-source.ts');
    const config = { operation: 'fetch', connectHost: '127.0.0.1', port: target.port, tls: false, region: 'us-east-1', bucket: target.bucket, accessKeyId: target.user, secretId: 'k', pathStyle: true, maxBytes: 524288, key };
    const done = await functionSandbox(python)({ job: { source: objectStorageFunctionSource, parameters: { config: { value: JSON.stringify(config) } }, secrets: { k: target.password, __database_egress: 'x' } } });
    const value = (done as { value?: { outcome: string; content?: string } }).value;
    if (!value || value.outcome !== 'ok' || !value.content)
        throw new Error(`Object storage reading failed: ${value?.outcome}`);
    return Buffer.from(value.content, 'base64');
}
