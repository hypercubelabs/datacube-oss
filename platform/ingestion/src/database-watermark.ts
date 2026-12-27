// Numberless Comparison for Watermark: exact inteiro/decimal; UTC timestamp with microseconds.
import { Refusal } from '@datacube/contracts-ts';
import type { TypedValue } from '@datacube/contracts-ts';
function decimalParts(text: string): [
    bigint,
    number
] { const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text); if (!m)
    throw new Refusal(400, 'invalid_schema'); return [BigInt(`${m[1]}${m[2]}${m[3] ?? ''}`), (m[3] ?? '').length]; }
export function compareWatermarks(a: TypedValue, b: TypedValue): number {
    if (a.type !== b.type)
        throw new Refusal(400, 'invalid_schema');
    let x: bigint, y: bigint;
    if (a.type === 'integer' && b.type === 'integer') {
        x = BigInt(a.value);
        y = BigInt(b.value);
    }
    else if (a.type === 'decimal' && b.type === 'decimal') {
        const [an, as] = decimalParts(a.value), [bn, bs] = decimalParts(b.value);
        x = an * 10n ** BigInt(Math.max(as, bs) - as);
        y = bn * 10n ** BigInt(Math.max(as, bs) - bs);
    }
    else if (a.type === 'timestamp' && b.type === 'timestamp') {
        const value = (s: string) => { const m = /^(.*T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(s); if (!m)
            throw new Refusal(400, 'invalid_schema'); return BigInt(Date.parse(`${m[1]}Z`)) * 1000000n + BigInt((m[2] ?? '').padEnd(9, '0')); };
        x = value(a.value);
        y = value(b.value);
    }
    else
        throw new Refusal(422, 'capability_unsupported');
    return x < y ? -1 : x > y ? 1 : 0;
}
