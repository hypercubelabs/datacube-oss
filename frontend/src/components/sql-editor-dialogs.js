// SQL Editor dialogues linked to the server (File › Add to dashboard). Texts come from the language catalog.
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';

// Dashboard choice: a new (default) or one of the ones that the person sees in GET /v1/dashboards.
export function addToDashboardBody(o = {}) {
  if (!o.dashboards && !o.error) return `<p role="status">${esc(t('sqlEditor.loadingDashboards'))}</p>`;
  const options = [`<option value="">${esc(t('sqlEditor.newDashboard'))}</option>`, ...(o.dashboards || []).map(d => `<option value="${esc(d.id)}">${esc(d.name || d.id)}</option>`)].join('');
  return `<label class="form-field">${esc(t('sqlEditor.dashboard'))}<select name="dashboard" data-focus="editor-add-dashboard">${options}</select></label>`;
}
