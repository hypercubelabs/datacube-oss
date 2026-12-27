// Pilot validation: Formatting the value of a numerical property (Foundry: Value formatting → Currency), stored in the type version.
// Only number; the currency is the one you model (code ISO 4217), never a guessed by the name of the property. The saved value does not change.
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {field} from './dx-kit.js';

export const formattable = p => ['integer', 'decimal', 'double'].includes(String(p?.type || '').toLowerCase());
const options = (list, current) => list.map(([value, label]) => `<option value="${value}" ${current === value ? 'selected' : ''}>${esc(label)}</option>`).join('');

const linkable = p => String(p?.type || '').toLowerCase() === 'string';

/** Fields of the Display section of the property editor (real type). DAT-248 (ONT-06): number also as percentage; text as link. */
export function valueFormatFields(p) {
  const f = p.valueFormatting || {};
  if (linkable(p)) return field(t('propertyFormat.renderAs'), `<select class="dx-input" name="vfKind">${options([['', t('propertyFormat.none')], ['link', t('propertyFormat.link')]], f.kind || '')}</select>`);
  if (!formattable(p)) return field(t('propertyFormat.renderAs'), `<span class="dx-mute">${esc(t('propertyFormat.onlyNumbers'))}</span>`);
  return field(t('propertyFormat.renderAs'), `<select class="dx-input" name="vfKind">${options([['', t('propertyFormat.none')], ['currency', t('propertyFormat.currency')], ['percent', t('propertyFormat.percent')]], f.kind || '')}</select>`)
    + field(t('propertyFormat.code'), `<input class="dx-input" name="vfCode" maxlength="3" autocomplete="off" value="${esc(f.currencyCode || '')}">`, t('propertyFormat.codeHint'))
    + field(t('propertyFormat.notation'), `<select class="dx-input" name="vfNotation">${options([['standard', t('propertyFormat.standard')], ['compact', t('propertyFormat.compact')]], f.notation || 'standard')}</select>`);
}

/** What to save: {value: undefined} keeps (property without formatting possible), {value: null} takes the formatting, {error} refuses. */
export function readValueFormat(form, p) {
  const data = new FormData(form), kind = data.get('vfKind');
  if (linkable(p)) return {value: kind === 'link' ? {kind: 'link'} : null};
  if (!formattable(p)) return {value: undefined};
  if (kind === 'percent') return {value: {kind: 'percent'}};
  if (kind !== 'currency') return {value: null};
  const code = String(data.get('vfCode') || '').trim().toUpperCase();
  const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('currency') : null;
  if (!/^[A-Z]{3}$/.test(code) || (known && !known.includes(code))) return {error: t('propertyFormat.badCode')};
  return {value: {kind: 'currency', currencyCode: code, notation: data.get('vfNotation') === 'compact' ? 'compact' : 'standard'}};
}
