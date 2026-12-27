import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';

// The destination is chosen on the page after loading the actual Workspace folders.
export function migrationNewDialog(o){
 return `<div class="modal-wrap mgn-wrap" data-modal-root><section class="mgn" role="dialog" aria-modal="true" aria-labelledby="mgn-title"><header><h2 id="mgn-title">${t('migration.new')}</h2><button type="button" class="mgn-x" data-a="closeOverlay" aria-label="${t('migration.cancel')}">×</button></header><div class="mgn-body"><p>${t('migration.notice')}</p><label class="mgn-f"><span>${t('migration.name')}</span><input name="name" data-in="mgNewName" value="${esc(o.name??'')}" maxlength="128" autocomplete="off"></label></div><footer><button type="button" class="mgn-btn" data-a="closeOverlay">${t('migration.cancel')}</button><button type="button" class="mgn-btn primary" data-a="mgOpen">${t('migration.continue')}</button></footer></section></div>`;
}
