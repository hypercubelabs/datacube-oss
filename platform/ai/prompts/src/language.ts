// Language of Tess response. The server decides the language (context.language, if not the last question language, except that of previous questions of conversation, but the preference of the person) and repeats a short instruction
// it is explicit in the messages that he himself adds to the model, because messages in portuguese after the system weigh more than the system rule.
export type ReplyLanguage = 'pt' | 'en' | 'es';

/** Functional words (without accent) of each language; the language of the question is what most appears and needs to win the second. Tie or little evidence = none. */
const stop: Record<ReplyLanguage, readonly string[]> = {
  pt: ['o', 'os', 'as', 'um', 'uma', 'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'nos', 'nas', 'que', 'com', 'para', 'por', 'nao', 'sao', 'esta', 'estao', 'ha', 'qual', 'quais', 'quantos', 'quantas', 'voce', 'ele', 'ela', 'meu', 'minha', 'mais', 'foi', 'tem', 'pedido', 'pedidos', 'mostre', 'liste', 'quem', 'como', 'onde', 'quando', 'e', 'a'],
  en: ['the', 'is', 'are', 'was', 'were', 'there', 'of', 'to', 'and', 'with', 'for', 'what', 'which', 'how', 'many', 'much', 'who', 'where', 'when', 'you', 'not', 'in', 'this', 'that', 'have', 'has', 'show', 'list', 'me', 'my', 'does', 'do', 'it', 'on', 'at', 'from', 'about', 'status', 'orders', 'order'],
  es: ['el', 'los', 'las', 'un', 'una', 'de', 'del', 'en', 'que', 'con', 'para', 'por', 'no', 'son', 'hay', 'esta', 'estan', 'cual', 'cuales', 'cuantos', 'cuantas', 'cuanto', 'como', 'donde', 'cuando', 'quien', 'usted', 'se', 'y', 'mi', 'mis', 'tiene', 'tienen', 'muestra', 'pedidos', 'pedido', 'estado', 'es', 'al', 'lo'],
};
const wordsOf = (text: string): string[] => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Detects the language of a text by counting functional words. Spanish (' ¡) score signals are worth evidence. Tie = undefined. */
export function detectLanguage(text: string): ReplyLanguage | undefined {
  const words = wordsOf(String(text).slice(0, 2000));
  if (words.length === 0) return undefined;
  const score: Record<ReplyLanguage, number> = { pt: 0, en: 0, es: 0 };
  for (const lang of Object.keys(stop) as ReplyLanguage[]) score[lang] = words.filter(word => stop[lang].includes(word)).length;
  if (/[¿¡]/.test(text)) score.es += 2;
  if (/[çãõêâô]/.test(text.toLowerCase())) score.pt += 2;
  if (/ñ/.test(text.toLowerCase())) score.es += 2;
  const ranked = (Object.keys(score) as ReplyLanguage[]).sort((a, b) => score[b] - score[a]);
  const [best, second] = [ranked[0]!, ranked[1]!];
  // A functional word is enough when no other language scores; if there is a dispute, it requires 2.
  return score[best] > score[second] && (score[best] >= 2 || (score[best] >= 1 && score[second] === 0)) ? best : undefined;
}

const tagOf = (value: unknown): string | undefined => (typeof value === 'string' && /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8}){0,3}$/.test(value) ? value : undefined);

/** BCP 47 for one of the three languages with own instruction; another valid language returns as the label itself. */
export function replyLanguageOf(tag: unknown): ReplyLanguage | string | undefined {
  const valid = tagOf(tag);
  if (!valid) return undefined;
  const primary = valid.split('-')[0]!.toLowerCase();
  return primary === 'pt' || primary === 'en' || primary === 'es' ? primary : valid;
}

/**
 * * Short and explicit instruction, in the language of the answer itself, repeated in each message that the server adds after the tools.
 * Another valid language (BCP 47 tag) becomes "Reply in < English name>."
 */
export function replyInstruction(language: ReplyLanguage | string | undefined): string {
  if (language === undefined) return '';
  if (language === 'pt') return 'Responda em português.';
  if (language === 'en') return 'Reply in English.';
  if (language === 'es') return 'Responde en español.';
  let name: string = language;
  try { const label = new Intl.DisplayNames(['en'], { type: 'language' }).of(language); if (label && label !== language) name = label; } catch { /* nameless tag */ }
  return `Reply in ${name}.`;
}

/**
 * * Effective language of an invocation: the language that the person asked for from Tess and was recorded (preferred "Tess reply language", out of auto), otherwise context.language (the screen), or the language detected in the last question, but the previous clear question of the same conversation (previousQuestions, from the youngest to the oldest), but the preference of the person (only when nothing makes clear; out of evaluation). Without evidence, none.
 */
export function chooseReplyLanguage(input: { tessReply?: unknown; contextLanguage?: unknown; preferred?: unknown; question: string; previousQuestions?: string[] }): ReplyLanguage | string | undefined {
  let previous: ReplyLanguage | undefined;
  for (const q of (input.previousQuestions ?? []).slice(0, 5)) { previous = detectLanguage(q); if (previous) break; }
  return savedReplyLanguage(input.tessReply) ?? replyLanguageOf(input.contextLanguage) ?? detectLanguage(input.question) ?? previous ?? replyLanguageOf(input.preferred);
}

/** Language recorded as Tess preference ("Tess reply language"): pt, en or es. 'auto', empty or other value = none (valuate normal order). */
export function savedReplyLanguage(value: unknown): ReplyLanguage | undefined {
  return value === 'pt' || value === 'en' || value === 'es' ? value : undefined;
}

export type LanguageRequest =
  | { action: 'save'; language: ReplyLanguage }
  | { action: 'auto' }
  | { action: 'once'; language: ReplyLanguage };

const namesOf: Record<string, ReplyLanguage> = { portugues: 'pt', portuguese: 'pt', ingles: 'en', english: 'en', espanhol: 'es', espanol: 'es', spanish: 'es', castellano: 'es' };
const LANG = '(portugues|portuguese|ingles|english|espanhol|espanol|spanish|castellano)';
const PREP = String.raw`(?:em|in|en)(?:\s+(?:o|el|the))?`;
const VERB = String.raw`(?:respond\w*|fal(?:a|e|ar)|answer\w*|repl(?:y|ies)|speak|talk|contest\w*|habl\w*|converse\w*)`;
const reSave = new RegExp(String.raw`\b${VERB}\b(?:\s+\w+){0,3}?\s+${PREP}\s+${LANG}\b`);
const reStanding = new RegExp(String.raw`\b(?:sempre|always|siempre|a partir de agora|de agora em diante|from now on|de ahora en adelante|desde ahora)\s+(?:\w+\s+)?${PREP}\s+${LANG}\b`);
const reBare = new RegExp(String.raw`\b${PREP}\s+${LANG}\b`);
const reNegated = new RegExp(String.raw`\b(?:nao|nunca|never|not|dont|don t|do not|no)\s+(?:\w+\s+)?${VERB}\b`);
const reOnce = /\b(?:so esta|so essa|apenas esta|apenas essa|somente esta|somente essa|esta vez|desta vez|dessa vez|por esta vez|por una vez|this time|just this|only this|solo esta|solo por esta|just for this|only for this)\b/;
const reNotAReply = /\b(?:traduz\w*|translat\w*|traduc\w*|traduce\w*|como se diz|como se dice|how do you say|how to say|o que significa|que significa)\b|\bwhat is .{1,40} in\b/;
const reAuto = new RegExp(String.raw`\b(?:${VERB}|volt\w+|volv\w+|go back|back)\b.*\b(?:(?:idioma|lingua|language|lengua)\s+(?:(?:em que|que|in which|that|en que|en el que)\s+)?(?:eu|i|yo)\s+\w+|(?:na|no|in|en)\s+(?:a\s+)?(?:minha|meu|my|mi)\s+(?:lingua|idioma|language|lengua)|(?:no|in the|en el)\s+mesmo\s+idioma|same language|mismo idioma|(?:ao|a|to)\s+(?:modo\s+)?(?:automatico|auto|automatic))\b`);

/** Text in lowercases, without accent or punctuation (apostrophe turns space), words separated by a space. */
const flat = (text: string): string => String(text).slice(0, 600).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Detect requests in Portuguese, English or Spanish to change the language of Tess responses.
 * Use save for a standing preference, auto to follow the language of each message, and once for this reply only.
 * Return undefined for translation questions, negations or passing references to a language.
 */
export function detectLanguageRequest(text: string): LanguageRequest | undefined {
  const t = flat(text);
  if (!t || reNotAReply.test(t) || reNegated.test(t)) return undefined;
  if (reAuto.test(t)) return { action: 'auto' };
  const found = reSave.exec(t) ?? reStanding.exec(t) ?? (reOnce.test(t) ? reBare.exec(t) : null);
  if (!found) return undefined;
  const language = namesOf[found[1]!]!;
  return reOnce.test(t) ? { action: 'once', language } : { action: 'save', language };
}
