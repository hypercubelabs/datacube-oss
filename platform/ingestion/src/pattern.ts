// Column pattern (`FileColumnRule.pattern`): The server checks it in JavaScript and the function executes it in Python (re.fullmatch, with re.ASCII). The two dialects
// differ in everything that is advanced (lookbehind, named groups, flags, \Z, Unicode classes) and an expression that Python does not compile would overturn the execution.
// Therefore the accepted pattern is a small common subset: literal, character classes, \d \w \s (and denied), \b, anchors, groups, alternation and
// quantifiers. Rearview mirror, look ahead or behind and inline signal are refused, and a group with unlimited quantifier within another quantifier
// unlimited (the format of the catastrophic backtracking) as well.

export const maxPatternChars = 200;

const plainEscapes = new Set(['d', 'D', 'w', 'W', 's', 'S', 'b', 'B', 't', 'n', 'r']);
const punctuation = new Set(['\\', '/', '.', '^', '$', '*', '+', '?', '(', ')', '[', ']', '{', '}', '|', '-', ':', ',', ';', '@', '#', '%', '&', '_', '=', '!', '~', '`', "'", '"', '<', '>', ' ']);

/** Is the default common subset of JavaScript and Python and compiles it in JavaScript? */
export function isPortablePattern(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > maxPatternChars) return false;
  let inClass = false;
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === '\\') {
      const next = pattern[index + 1];
      if (next === undefined || !(plainEscapes.has(next) || punctuation.has(next))) return false;
      if (inClass && next === 'B') return false; // Python does not accept the \B anchor within a class.
      index += 1;
      continue;
    }
    if (inClass) {
      if (char === ']') inClass = false;
      else if (char === '[') return false;
      continue;
    }
    if (char === '[') {
      inClass = true;
      if (pattern[index + 1] === ':' ) return false;
      continue;
    }
    if (char === '(' && pattern[index + 1] === '?' && pattern[index + 2] !== ':') return false;
    if (char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f) return false;
  }
  if (inClass) return false;
  if (hasNestedUnboundedQuantifier(pattern)) return false;
  try {
    new RegExp(pattern);
  } catch {
    return false;
  }
  return true;
}

/** `(...+...)+`, `(...*...)*`, `(...+...){2,}`: a repeated group without limit whose content also repeats without limit. */
function hasNestedUnboundedQuantifier(pattern: string): boolean {
  const stack: number[] = [];
  const groups: Array<[number, number]> = [];
  let inClass = false;
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === '\\') {
      index += 1;
    } else if (inClass) {
      if (char === ']') inClass = false;
    } else if (char === '[') {
      inClass = true;
    } else if (char === '(') {
      stack.push(index);
    } else if (char === ')' && stack.length > 0) {
      groups.push([stack.pop()!, index]);
    }
  }
  const unbounded = (text: string): boolean => /(?<!\\)(?:[*+]|\{[0-9]+,\})/.test(text.replace(/\\./g, '').replace(/\[[^\]]*\]/g, ''));
  return groups.some(([open, close]) => {
    const after = pattern.slice(close + 1, close + 8);
    return /^(?:[*+]|\{[0-9]+,\})/.test(after) && unbounded(pattern.slice(open + 1, close));
  });
}
