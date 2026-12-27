// Server refusals that the screen repeats and that bring a name inside: the template is translated and the name stays as it came.
import {phrase} from '../core/i18n.js';

// What uses the current ids of objects, with the count: "3 user edits, 1 link type".
const DEPENDENTS = {
  'user edit': n => phrase`${n} user edits`, link: n => phrase`${n} links`, 'link type': n => phrase`${n} link types`, 'saved list': n => phrase`${n} saved lists`,
  'action proposal': n => phrase`${n} action proposals`, 'comment thread': n => phrase`${n} comment threads`, automation: n => phrase`${n} automations`,
};
const ONE = {
  'user edit': () => phrase('1 user edit'), link: () => phrase('1 link'), 'link type': () => phrase('1 link type'), 'saved list': () => phrase('1 saved list'),
  'action proposal': () => phrase('1 action proposal'), 'comment thread': () => phrase('1 comment thread'), automation: () => phrase('1 automation'),
};
const dependents = list => list.split(', ').map(item => {
  const [, count, what] = /^(\d+) (.+)$/.exec(item) ?? [], kind = what?.replace(/s$/, '');
  return Object.hasOwn(ONE, kind ?? '') ? count === '1' ? ONE[kind]() : DEPENDENTS[kind](count) : item;
}).join(', ');

const TEMPLATES = [
  [/^The primary key of (.+) can't change while (.+) uses? the current object IDs\. Remove them first, or keep the primary key\.$/,
    (type, list) => phrase`The primary key of ${type} can't change yet. These use the current object IDs: ${dependents(list)}. Remove them first, or keep the primary key.`],
  [/^The primary key of (.+) can't change because this type writes its edits back to a table, and the rows of that table use the current object IDs\.$/,
    type => phrase`The primary key of ${type} can't change because this type writes its edits back to a table, and the rows of that table use the current object IDs.`],
  [/^(\d+) rows? of the source ha(?:s|ve) no value for (.+)\. The primary key needs a value in every row\.$/,
    (count, property) => phrase`Rows of the source with no value for ${property}: ${count}. The primary key needs a value in every row.`],
  [/^(.+) is not unique in the source: (\d+) rows? repeats? a value of another row\. The primary key needs a different value in every row\.$/,
    (property, count) => phrase`${property} is not unique in the source. Rows that repeat a value: ${count}. The primary key needs a different value in every row.`],
  [/^(\d+) values? of (.+) in the source can't become (.+)\. Choose another base type\.$/,
    (count, property, type) => phrase`Values of ${property} in the source that can't become ${type}: ${count}. Choose another base type.`],
  [/^(\d+) objects? ha(?:s|ve) a user edit on (.+)\. Its base type can't change while an edit keeps a value of the current type\.$/,
    (count, property) => phrase`Objects with a user edit on ${property}: ${count}. Its base type can't change while an edit keeps a value of the current type.`],
  [/^The primary key of (.+) has just changed and its objects are still getting their new IDs\. Try again in a few minutes\.$/,
    type => phrase`The primary key of ${type} has just changed and its objects are still getting their new IDs. Try again in a few minutes.`],
  [/^(.+) is the primary key of (.+), and an Action cannot change it\. Remove it from the rules of the Action\.$/,
    (property, type) => phrase`${property} is the primary key of ${type}, and an Action cannot change it. Remove it from the rules of the Action.`],
];
/** The known refusal, translated, or null. */
export function knownRefusal(message) {
  for (const [pattern, text] of TEMPLATES) { const found = pattern.exec(message ?? ''); if (found) return text(...found.slice(1)); }
  return null;
}
export const serverRefusal = message => knownRefusal(message) ?? phrase(message);
