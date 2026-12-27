// Governance pages of the Catalog (DAT-102), routes #/catalog?govern=...: Governed Tags (list, tag page, Automations, Account Permissions),
// Create automation and New policy. Dialogs of every governance screen are drawn here and inside the Catalog page (dialogHtml).
import {governedTagsPage, governedTagPage} from '../actions/governed-tags.js';
import {automationCreatePage} from '../actions/tag-automations.js';
import {policyCreatePage} from '../actions/policies.js';
import {dialogHtml} from '../actions/governance-core.js';

export function pageGovern(params) {
  const page = params.govern === 'tag' && params.key ? governedTagPage(params)
    : params.govern === 'automation-create' ? automationCreatePage()
    : params.govern === 'policy-create' ? policyCreatePage(params)
    : governedTagsPage(params);
  return `<div class="gv-host" data-govern="${params.govern === 'tag' ? 'tag' : params.govern}">${page}${dialogHtml()}</div>`;
}
