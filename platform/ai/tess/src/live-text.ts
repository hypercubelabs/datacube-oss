// DAT-174 T2: Incremental extractor of live text. The output of the model is the JSON of Tess protocol (protocol.ts/parseTurn). Only the
// content of the `answer` field of the top object is issued to the user; tool calls, partial arguments and any other field never leaves.
// Nothing here executes tool: the decision remains parseTurn on the full text after the end of the shift.

/** `answer` limit (the same as parseTurn). */
export const maxLiveAnswerChars = 32_000;

type Phase =
  | 'seek' // outside the object: loose text or fence ```json
  | 'key' // inside the top object, waiting for key (or `}`)
  | 'keyText' // reading the key characters
  | 'colon' // after key, waiting `:`
  | 'value' // after `:`, waiting for the first character of the value
  | 'skip' // skipping a value that is not `answer`
  | 'afterSkip' // end of a string skipped on level 1
  | 'answer' // within the `answer` string: issues
  | 'done';

export interface LiveText {
  /** Feed with the next piece of the raw output of the template. Returns the new text of `answer` (empty if nothing). */
  push(chunk: string): string;
  /** Restart (new model attempt). */
  reset(): void;
  /** `answer` text issued so far. */
  text(): string;
}

export function createLiveText(): LiveText {
  let phase: Phase = 'seek';
  let key = '';
  let keyEscape = false;
  let depth = 0; // depth within a jump value
  let inString = false;
  let stringEscape = false;
  let escape: '' | 'esc' | 'u' = '';
  let unicode = '';
  let highSurrogate = '';
  let emitted = '';
  let blocked = false; // saw `toolCalls`: nothing else leaves this exit

  const decodeEscape = (ch: string): string => ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '/': '/', '\\': '\\', '"': '"' } as Record<string, string>)[ch] ?? '';

  function answerChar(ch: string, out: string[]): void {
    if (escape === 'u') {
      unicode += ch;
      if (unicode.length < 4) return;
      const code = Number.parseInt(unicode, 16);
      escape = ''; unicode = '';
      if (Number.isNaN(code)) return;
      const unit = String.fromCharCode(code);
      if (code >= 0xd800 && code <= 0xdbff) { highSurrogate = unit; return; }
      if (highSurrogate) { out.push(code >= 0xdc00 && code <= 0xdfff ? highSurrogate + unit : unit); highSurrogate = ''; return; }
      out.push(unit);
      return;
    }
    if (escape === 'esc') {
      escape = '';
      if (ch === 'u') { escape = 'u'; unicode = ''; return; }
      out.push(decodeEscape(ch));
      return;
    }
    if (ch === '\\') { escape = 'esc'; return; }
    if (ch === '"') { phase = 'done'; return; }
    out.push(ch);
  }

  function push(chunk: string): string {
    const out: string[] = [];
    for (const ch of chunk) {
      if (phase === 'done') break;
      switch (phase) {
        case 'seek':
          if (ch === '{') { phase = 'key'; }
          break;
        case 'key':
          if (ch === '"') { phase = 'keyText'; key = ''; keyEscape = false; }
          else if (ch === '}') phase = 'done';
          break;
        case 'keyText':
          if (keyEscape) { key += ch; keyEscape = false; }
          else if (ch === '\\') keyEscape = true;
          else if (ch === '"') phase = 'colon';
          else if (key.length < 64) key += ch;
          break;
        case 'colon':
          if (ch === ':') phase = 'value';
          break;
        case 'value':
          if (/\s/.test(ch)) break;
          if (key === 'toolCalls') blocked = true;
          if (key === 'answer' && ch === '"' && !blocked) { phase = 'answer'; escape = ''; break; }
          // Any other value is jumped without issuing.
          phase = 'skip'; depth = 0; inString = false; stringEscape = false;
          if (ch === '"') inString = true;
          else if (ch === '{' || ch === '[') depth = 1;
          else if (ch === ',') phase = 'key';
          else if (ch === '}') phase = 'done';
          break;
        case 'skip':
          if (inString) {
            if (stringEscape) stringEscape = false;
            else if (ch === '\\') stringEscape = true;
            else if (ch === '"') { inString = false; if (depth === 0) phase = 'afterSkip'; }
          } else if (ch === '"') inString = true;
          else if (ch === '{' || ch === '[') depth++;
          else if (ch === '}' || ch === ']') {
            if (depth === 0) { phase = 'done'; break; }
            depth--;
          } else if (ch === ',' && depth === 0) phase = 'key';
          break;
        case 'answer':
          answerChar(ch, out);
          break;
        default:
          // 'afterSkip' (end of a string skipped at level 1): wait for comma or closing.
          if (ch === ',') phase = 'key';
          else if (ch === '}') phase = 'done';
      }
    }
    let text = out.join('');
    if (text === '') return '';
    const room = maxLiveAnswerChars - emitted.length;
    if (room <= 0) return '';
    if (text.length > room) text = text.slice(0, room);
    emitted += text;
    return text;
  }

  return {
    push,
    reset() {
      phase = 'seek'; key = ''; keyEscape = false; depth = 0; inString = false; stringEscape = false; escape = ''; unicode = ''; highSurrogate = ''; emitted = ''; blocked = false;
    },
    text: () => emitted,
  };
}
