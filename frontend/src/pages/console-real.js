import {dxi,head} from './dx-kit.js';
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';

export function objectTypeApiTab(type) {
  const id=encodeURIComponent(type.id);
  const operations=[
    [t('ontology.api.type'), `GET /v1/object-types/${id}`],
    [t('ontology.api.objects'), `GET /v1/objects?type=${id}`],
  ];
  return head(t('ontology.api.title'),{icon:'link',sub:t('ontology.api.description'),actions:`<a class="btn" href="#/settings?section=developer&amp;view=access-tokens">${dxi('link')}${esc(t('identity.tokensTitle'))}</a>`})
    +operations.map(([label,operation])=>`<div class="dx-code"><div class="dx-code-h"><span>${esc(label)}</span></div><pre>${esc(operation)}</pre></div>`).join('');
}
