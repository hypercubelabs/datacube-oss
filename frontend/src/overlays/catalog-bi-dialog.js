// "Open in Tableau Cloud" and "Open in Power BI workspace" (CAT-13): Datacube does not account for the partner's service, so the
// dialog delivers what the service asks (host, port, HTTP path, catalog, schema, table), indicates the personal access token
// (user "token") and opens the partner's website. No secret: neither in the partner URL nor in what is copied.
import {standardModal} from '../components/modal-standard.js';
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';

export const BI_SERVICES = Object.freeze({
  Tableau: {name: 'Tableau Cloud', url: 'https://online.tableau.com/', step: 'catalog.bi.cloudStepTableau'},
  'Power BI': {name: 'Power BI workspace', url: 'https://app.powerbi.com/', step: 'catalog.bi.cloudStepPowerBi'},
});
export function biCloudValues(tool, conn, table) {
  const rows = [[t('compute.connect.hostname'), conn.hostname], [t('compute.connect.port'), conn.port], [t('compute.connect.httpPath'), conn.httpPath], [t('catalog.bi.catalog'), table.catalog], [t('catalog.bi.schema'), table.schema], [t('catalog.bi.table'), table.name]];
  if (tool === 'Tableau') rows.push([t('compute.connect.jdbcUrl'), conn.jdbcUrl]);
  return [...rows, [t('compute.connect.user'), 'token'], [t('compute.connect.password'), t('compute.connect.passwordValue')]].filter(([, value]) => value);
}
export function biCloudDialog(o) {
  const service = BI_SERVICES[o.tool] || BI_SERVICES.Tableau, rows = biCloudValues(o.tool, o.conn, o.table);
  const body = `<p>${esc(t(service.step))}</p><dl class="warehouse-overview-fields">${rows.map(([label, value]) => `<div class="warehouse-overview-field"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl><p class="catalog-form-help">${esc(t('catalog.bi.cloudToken'))}</p>`;
  const footer = `<footer><button class="btn" type="button" data-a="catalogCloseCreate">${esc(t('dialogs.close'))}</button><button class="btn" type="button" data-a="catalogBiCloudCopy">${esc(t('compute.connect.copyValues'))}</button><button class="btn" type="button" data-a="catalogBiCloudToken">${esc(t('catalog.bi.cloudMakeToken'))}</button><button class="btn primary" type="button" data-a="catalogBiCloudOpen">${esc(t('catalog.bi.cloudOpen', {service: service.name}))}</button></footer>`;
  return standardModal({id: 'catalog-dialog-title', title: t('catalog.bi.cloudTitle', {service: service.name}), body: body + footer, className: 'catalog-create-dialog warehouse-connect-dialog', closeAction: 'catalogCloseCreate'});
}
