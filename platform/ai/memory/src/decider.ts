// ADR-14/15: closed and deterministic questions. Remote adapters do not have transport in F2.
import { Refusal } from '@datacube/contracts-ts';
import type { Memory, MemoryRequest } from '@datacube/contracts-ts';
export const normalize = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const words = (text: string): Set<string> => new Set(normalize(text).match(/[a-z0-9]+/g)?.filter(word => word.length > 2) ?? []);
export function similarity(a: string, b: string): number {
    const left = words(a), right = words(b);
    const intersection = [...left].filter(word => right.has(word)).length;
    return intersection / Math.max(1, new Set([...left, ...right]).size);
}
export interface MemoryChoice {
    store: boolean;
    liveState: boolean;
    scope: Memory['scope'];
    kind: Memory['kind'];
    confidence: number;
    confirmed: boolean;
    target: string | null;
    decider: 'local_rules';
}
export interface MemoryDecider {
    readonly kind: 'local_rules';
    decide(request: MemoryRequest, candidates: readonly Pick<Memory, 'ref' | 'text'>[]): MemoryChoice;
}
/** Do not maintain operational status. Recurring dates ("day 5 of each month") continue to be combined. */
export function isLiveState(text: string): boolean {
    const value = normalize(text);
    return /\b(status|prazo|responsavel|saldo|estoque|preco|valor da tabela)\b/.test(value)
        || /\b\d{1,2}[\/-]\d{1,2}(?:[\/-]\d{2,4})?\b|\b\d{4}-\d{2}-\d{2}\b/.test(value)
        || /(?:r\$|us\$|\$)\s*\d|\b(?:vence|vencimento|entrega prevista)\b/.test(value);
}
export function createMemoryDecider(kind: string = 'local_rules', minimumSimilarity = 0.8): MemoryDecider {
    if (kind !== 'local_rules')
        throw new Refusal(422, 'capability_unsupported', [{ field: 'decider', reason: 'unsupported' }]);
    if (!Number.isFinite(minimumSimilarity) || minimumSimilarity < 0 || minimumSimilarity > 1)
        throw new RangeError('Invalid minimumSimilarity');
    return {
        kind: 'local_rules',
        decide(request, candidates) {
            const text = normalize(request.text);
            const cue = /\b(lembre|lembrar|decidimos|a partir de agora|sempre|nunca|prefiro)\b/.test(text);
            const liveState = isLiveState(text);
            const best = candidates.map(candidate => ({ candidate, score: similarity(request.text, candidate.text) }))
                .filter(item => item.score >= minimumSimilarity)
                .sort((a, b) => b.score - a.score || a.candidate.ref.id.localeCompare(b.candidate.ref.id))[0];
            const kind = /\bprefiro\b/.test(text) ? 'preference' : /\bdecidimos\b/.test(text) ? 'decision'
                : /\b(passo a passo|primeiro.*depois)\b/.test(text) ? 'recipe' : request.kind;
            // The explicit scope of the API is the choice of the person. Object context is never lowered to personnel by the model.
            return { store: !liveState && (request.explicitRequest || cue), liveState, scope: request.scope, kind,
                confidence: request.explicitRequest ? 1 : cue ? 0.8 : 0, confirmed: request.explicitRequest,
                target: request.target?.id ?? best?.candidate.ref.id ?? null, decider: 'local_rules' };
        },
    };
}
