// What a Tess answer shows besides its text: the tables it used (Sources chips) and, when the question asked for numbers, the result table of
// the query Tess ran. One renderer for Tess (prefix 'one'), the SQL Editor panel and the Home drawer (prefix 'tess'); the data comes from
// src/services/tess-answer.js (sourceChips, runTable), always read with the person's own session.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';

// DAT-203: in Tess the sources are compact, as in the reference: "N sources" opens the list and a source chip next to it.
const oneSources = sources => `<div class="one-sources" aria-label="${phrase`Tables used`}"><details class="one-sources-list"><summary>${phrase`${sources.length} source`}${sources.length === 1 ? '' : 's'}</summary><div class="one-sources-chips">${sources.map(source => `<span class="one-source-chip" title="${esc(source.name)}">${esc(source.name)}</span>`).join('')}</div></details><span class="one-source-origin">${phrase`Tables (${sources.length})`}</span></div>`;
export const answerSources = (sources, prefix = 'tess') => sources?.length && prefix === 'one' ? oneSources(sources) : sources?.length
  ? `<div class="${prefix}-sources" aria-label="${phrase`Tables used`}"><span>${phrase`Sources`}</span>${sources.map(source => `<span class="${prefix}-source-chip" title="${esc(source.name)}">${esc(source.name)}</span>`).join('')}</div>` : '';
export const answerTable = (table, prefix = 'tess') => table?.columns
  ? `<div class="${prefix}-answer-table" role="region" aria-label="${phrase`Query result`}" tabindex="0"><table><thead><tr>${table.columns.map(name => `<th scope="col">${esc(name)}</th>`).join('')}</tr></thead><tbody>${table.rows.map(row => `<tr>${row.map(value => `<td>${esc(value ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>${table.more ? `<p class="${prefix}-answer-more">${phrase`Showing the first rows only.`}</p>` : ''}</div>` : '';
export const answerExtras = (message, prefix = 'tess') => `${message.table ? answerTable(message.table, prefix) : ''}${answerSources(message.sources, prefix)}${message.resultError ? `<p class="${prefix}-answer-more">${esc(message.resultError)}</p>` : ''}`;
