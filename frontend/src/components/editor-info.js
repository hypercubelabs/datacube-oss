// Contents of SQL Editor Info panel. For what is on the server, data comes from Workspace (services/editor-info.js) asset;
// the saved query uses the date of the last edition that the server registered.
import {esc} from '../core/utils.js';
import {t, formatDate} from '../core/i18n.js';
import {spinner} from '../shell/skeletons.js';
import {assetIdOf, ensureEditorInfo} from '../services/editor-info.js';

const when = value => value && Number.isFinite(Date.parse(value)) ? formatDate(value) : '—';
const list = rows => `<dl class="asset-details">${rows.map(([label, value]) => `<dt>${esc(label)}</dt><dd>${esc(value || '—')}</dd>`).join('')}</dl>`;
const labels = () => [t('sqlEditor.infoName'), t('sqlEditor.infoType'), t('sqlEditor.infoOwner'), t('sqlEditor.infoPath'), t('sqlEditor.infoModified')];

export function editorInfoBody(resource, info) {
  const [name, type, owner, path, modified] = labels();
  // What only exists in the browser (local prototype) shows what the browser saves.
  if (!assetIdOf(resource.id)) return list([[name, resource.name], [type, resource.type], [owner, resource.owner], [path, `${resource.folder}/${resource.name}`], [modified, when(resource.updatedAt)]]);
  if (info?.id !== resource.id) ensureEditorInfo(resource.id);
  if (info?.id !== resource.id || info.status === 'loading') return `<p role="status">${spinner('inline')}${esc(t('sqlEditor.infoLoading'))}</p>`;
  if (info.status === 'error') return `<p role="alert">${esc(info.error)}</p><button class="btn" data-a="editorInfoRetry">${esc(t('sqlEditor.retry'))}</button>`;
  const entry = info.entry;
  return list([[name, entry.name], [type, resource.type], [owner, entry.owner], [path, entry.path], [modified, when(resource.remote?.lastEditedAt || entry.updatedAt)]]);
}
