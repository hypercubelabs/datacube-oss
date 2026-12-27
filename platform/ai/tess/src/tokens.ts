// DAT-177 T5: context token count. No local tokenizer for the model, the count is a LIMITE SUPERIOR bytes (never underestimates), always marked
// as `estimated`. When the provider returns the actual use, the provider number is valid (`provider`) and calibrates the family reason.
export type TokenMethod = 'estimated' | 'provider';
export interface TokenCount { tokens: number; method: TokenMethod }
/** Bytes UTF-8 by token used as divider: smaller = more conservative. Unknown family uses 3 (Portuguese cover and code with slack). */
const BYTES_PER_TOKEN: Record<string, number> = { default: 3, openai: 3.5, anthropic: 3.2, llama: 3 };
export function modelFamily(modelId: string): string {
  const id = modelId.toLowerCase();
  return /gpt|o[0-9]|terra|openai/.test(id) ? 'openai' : /claude|anthropic/.test(id) ? 'anthropic' : /llama|mistral|qwen/.test(id) ? 'llama' : 'default';
}
const PER_MESSAGE_OVERHEAD = 4;
export function estimateTokens(text: string, family = 'default'): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / (BYTES_PER_TOKEN[family] ?? BYTES_PER_TOKEN.default!));
}
export const messageTokens = (content: string, family = 'default'): number => estimateTokens(content, family) + PER_MESSAGE_OVERHEAD;
/** Total of an assembly (prompt message list). Recounted after final assembly (RC1). */
export function assemblyTokens(messages: ReadonlyArray<{ content: string }>, family = 'default'): TokenCount {
  return { tokens: messages.reduce((n, m) => n + messageTokens(m.content, family), 0), method: 'estimated' };
}
