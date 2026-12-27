import {t} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {skeleton} from '../shell/skeletons.js';
import {AI_USAGE_NAMES, GATEWAY_USAGE_TABLE} from '../services/ai-usage-api.js';

const label = key => esc(t('aiUsage.' + key));
const CODES = ['credential_missing', 'credential_unverified', 'credential_rejected'];
const result = r => r ? `<p class="ai-usage-result" role="status">${esc(t('aiUsage.code.' + (CODES.includes(r.code) ? r.code : 'credential_unverified')))}</p>` : '';
const connection = (c, u) => `<li><strong>${esc(c.name)}</strong> <button type="button" class="btn" data-a="aiUsageTest" data-id="${esc(c.id)}" ${u.busy ? 'disabled' : ''}>${label('test')}</button>${result(u.tests?.[c.id])}</li>`;

// Provider card: key form, saved connections (encrypted key, never shown) and gateway table, which works without credentials.
export function aiUsagePage(u) {
  if (!u || u.status === 'loading') return `<section class="ai-usage">${skeleton(t('aiUsage.loading'))}</section>`;
  if (u.status === 'error') return `<section class="ai-usage" role="alert"><p>${esc(u.error || '')}</p><button type="button" class="btn" data-a="aiUsageRetry">${label('retry')}</button></section>`;
  const provider = AI_USAGE_NAMES[u.provider] || '';
  const mine = u.connections.filter(c => c.provider === u.provider);
  return `<section class="ai-usage">
  <p><a href="#/data-ingestion">${label('back')}</a></p>
  <h1>${esc(provider)}</h1>
  <p>${label('intro')}</p>
  ${u.error ? `<p role="alert" class="form-error">${esc(u.error)}</p>` : ''}
  <form data-submit="aiUsageConnect" class="custom-connector-form">
    <label class="form-field">${label('name')}<input name="name" type="text" maxlength="128" required value="${esc(provider)}"></label>
    <label class="form-field">${label('adminApiKey')}<input name="adminApiKey" type="password" maxlength="4096" required autocomplete="new-password"></label>
    <p>${label('keyHelp')}</p>
    <button type="submit" class="btn primary" ${u.busy ? 'disabled' : ''}>${label('save')}</button>
  </form>
  <h2>${label('connections')}</h2>
  ${mine.length ? '<ul>' + mine.map(c => connection(c, u)).join('') + '</ul>' : `<p>${label('none')}</p>`}
  <h2>${label('available')}</h2>
  <p>${label('availableText')}</p>
  <p><code>${esc(GATEWAY_USAGE_TABLE)}</code></p>
  <button type="button" class="btn" data-a="aiUsageQuery">${label('query')}</button>
</section>`;
}
