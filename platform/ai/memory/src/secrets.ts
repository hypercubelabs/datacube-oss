// Closed failure: nothing of the secret message reaches the extractor. There is no log or chunk returned in the refusal.
import { Refusal } from '@datacube/contracts-ts';
const patterns: RegExp[] = [
    /\b(?:senha|password|passwd|pwd|token|secret|segredo|api[ _-]?key|chave(?: de api)?)\s*(?:[:=]|(?:e|é)\s)\s*\S+/iu,
    /\bBearer\s+\S+/iu,
    /\b(?:sk[-_](?:proj[-_])?[a-z0-9_-]{10,}|gh[pousr]_[a-z0-9]{15,}|github_pat_[a-z0-9_]+|AKIA[A-Z0-9]{16})\b/iu,
    /-----BEGIN (?:[A-Z ]*PRIVATE KEY|CERTIFICATE)-----/u,
    /\beyJ[a-z0-9_-]+\.eyJ[a-z0-9_-]+\.[a-z0-9_-]+/iu,
    /\b\d{3}\.?\d{3}\.?\d{3}[- ]?\d{2}\b/u, // CPF, including no score
    /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}[- ]?\d{2}\b/u,
    /\b(?:\d[ -]?){13,19}\b/u,
    /\b(?:cpf|rg|passaporte|passport|cartao|cartão)\s*[:=]?\s*[a-z0-9.-]{4,}/iu,
    /https?:\/\/[^\s/]+:[^\s/]+@/iu,
];
// A canonical UUID (8-4-4-4-12 hex, word border) is no secret: his digits sequences married the card rules and CPF (about 0.17% of UUIDs).
// Only it comes out of the text before the rules; long hexa, base64 and prefixed tokens remain subject to them, and the data pasted next to a UUID remains visible.
const systemIds = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
export function containsSecret(value: unknown): boolean {
    const text = (typeof value === 'string' ? value : JSON.stringify(value)).replace(systemIds, ' id ');
    return patterns.some(pattern => pattern.test(text));
}
export function assertSafe(value: unknown): void {
    if (containsSecret(value))
        throw new Refusal(400, 'invalid_schema', [{ field: 'content', reason: 'denied' }]);
}
export function extractorMessages(messages: readonly {
    role: string;
    content: string;
}[]): Array<{
    role: 'user';
    content: string;
}> {
    // Only the speech of the person can propose combined; sistema/tool/assistant messages do not gain authority.
    return messages.filter(message => message.role === 'user' && !containsSecret(message.content))
        .map(message => ({ role: 'user', content: message.content }));
}
