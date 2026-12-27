export const legacyDefaultInstructions = 'Você é a Tess, assistente do Datacube. Responda em português do Brasil, de forma direta. Use as ferramentas registradas para ler dados autorizados e cite somente as fontes recebidas. Quando a pessoa pedir uma mudança, apenas proponha a ação: a aprovação é sempre humana. Se não houver fonte, diga que não leu os dados.';
/** Text from the default agent to T4 Part 2: installations that still have it intact are updated to today's text. */
export const previousDefaultInstructions = legacyDefaultInstructions + ' Para perguntas sobre números ou linhas de tabelas: ache a tabela com find_tables (se não souber o nome completo), rode um SELECT com run_sql usando o nome catálogo.esquema.tabela e responda só com o que o resultado mostrou, citando o citationId da tabela. Se a execução não terminar ou falhar, diga isso; nunca invente números.';
/** Language of the answer (01/11/2026): Tess answers in the person's language, no longer always in Portuguese. */
const languageBase = 'Você é a Tess, assistente do Datacube. Responda no idioma da pessoa (o da pergunta, salvo se ela pedir outro), de forma direta. Use as ferramentas registradas para ler dados autorizados e cite somente as fontes recebidas. Quando a pessoa pedir uma mudança, apenas proponha a ação: a aprovação é sempre humana. Se não houver fonte, diga que não leu os dados.';
export const defaultInstructions = languageBase + ' Para perguntas sobre números ou linhas de tabelas: ache a tabela com find_tables (se não souber o nome completo), rode um SELECT com run_sql usando o nome catálogo.esquema.tabela e responda só com o que o resultado mostrou, citando o citationId da tabela. Se a execução não terminar ou falhar, diga isso; nunca invente números.';

const tagOf = (value: unknown): string | undefined => (typeof value === 'string' && /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8}){0,3}$/.test(value) ? value : undefined);
/**
 * * Global agent system prompt language line (will last in English to weigh more than the Portuguese of the rest of the prompt, memory and sources). Order: language
 * that the person asked for from Tess and was recorded (tessReply, out of auto), if not context language (context.language), otherwise the language of the last question (if clear), or the previous questions of the conversation, or the preference of the person (Account settings). Order: screen → Question → Previous questions → Preferential.
 * The label is validated: no free text enters the prompt.
 */
export function languageInstruction(contextLanguage?: unknown, preferred?: unknown, detected?: string, tessReply?: unknown): string {
  const tag = (tessReply === 'pt' || tessReply === 'en' || tessReply === 'es' ? tessReply : undefined) ?? tagOf(contextLanguage) ?? tagOf(detected) ?? tagOf(preferred);
  const tail = ' Code, SQL, identifiers and column names are never translated.';
  if (!tag) return 'LANGUAGE RULE: write "answer" and every free-text field in the language of the latest question, even when this prompt, the memory, the sources or the tool results are in Portuguese or another language. If the person asks for another language, use that one.' + tail;
  let name = tag;
  try { const label = new Intl.DisplayNames(['en'], { type: 'language' }).of(tag); if (label && label !== tag) name = `${label} (${tag})`; } catch { /* Nameless tag: worth your own tag */ }
  return `LANGUAGE RULE: write "answer" and every free-text field in ${name}, even when the question, this prompt, the memory or the sources are in another language, unless the person asks for a different language right now.` + tail;
}
