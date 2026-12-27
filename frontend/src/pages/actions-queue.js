import {ACTION_LIFECYCLE as dt} from '../core/action-definition-lifecycle-strings.js';
import {resourceMenuButton} from '../components/resource-lifecycle-menu.js';
import {PROPOSAL_LIFECYCLE as pt} from '../core/proposal-lifecycle-strings.js';
import {personLabel,proposerLabel} from '../services/people.js';
import {AFX} from '../core/action-function-strings.js';
// Actions and approvals on the real API. Action types are the published definitions; proposals wait for a human decision;
// an approval lets a different person invoke. Reasons (separation of duties, expiry, state) are shown as state, not errors.
import {esc} from '../core/utils.js';
import {S} from '../core/store.js';
import {skeleton} from '../shell/skeletons.js';
import {dxi,badge,head,searchBox,empty,kv,tabs,num} from './dx-kit.js';
import {actionsState,me} from '../actions/action-queue.js';
import {isProposing} from '../actions/action-propose.js';
import {actionRulesEditor} from './action-rules-editor.js';
import {realState} from '../services/dx-real.js';
import {actionInput,actionPreview} from './action-preview.js';
import {phrase, intlLocale} from '../core/i18n.js';
import {actionLabel,definitionOf,parameterLabel,propertyLabel,recordTitle,typeLabel,valueText} from '../services/action-labels.js';
import {objectHref,objectKeyOf} from '../services/object-links.js';
import {objectTypeHref} from '../services/ontology-action-links.js';
const OFF=`disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"`;
const TABS=[['types','Action types'],['pending',phrase('To approve')],['mine',phrase('My proposals')],['approvals',phrase('Approvals')],['archived',pt.archivedList],['archivedTypes',dt.archivedList]];
const STATE={preview:[phrase('Pending'),'info'],approved:[phrase('Approved'),'ok'],rejected:[phrase('Rejected'),'bad'],expired:[phrase('Expired'),'gray'],invalidated:[phrase('Invalidated'),'warn'],revoked:[phrase('Revoked'),'warn']};
const stateBadge=s=>badge(...(STATE[s]||[s,'gray']));
const when=iso=>iso&&Number.isFinite(Date.parse(iso))?new Date(iso).toLocaleString(intlLocale(),{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—';
const short=d=>String(d||'').replace('sha256:','').slice(0,10);
// Who proposed, by the same source of the Approvals box (the subject who originated the proposal, with personLabel).
const proposerText=p=>proposerLabel(p.proposedBy,p.proposerSubjectId);
const value=v=>v===null||v===undefined?'':typeof v==='object'?JSON.stringify(v):String(v);
// The read object appears by the title (read by the API of objects in the opening of the proposal); without it, type and key.
const objectLink=(o,titles={})=>{const key=objectKeyOf(o.typeId,o.id),title=titles[o.id];return `<a href="${objectHref(o.typeId,o.id)}">${esc(title&&title!==key?title:typeLabel(o.typeId)+' · '+key)}</a>`;};

function listOf(u,name,render){
 const l=u.lists[name];
 if(!l||l.status==='loading')return skeleton(phrase('Loading'));
 if(l.status==='error')return empty(phrase('Unable to load'),l.error,`<button class="btn" data-a="aqRetry">${phrase`Try again`}</button>`);
 return render(l.items.filter(x=>!(u.query||'').trim()||JSON.stringify(x).toLowerCase().includes(u.query.toLowerCase())),l);
}
const types=items=>items.length?`<div class="dx-table" style="--cols:minmax(180px,1.6fr) minmax(160px,1.4fr) 100px 120px 90px 90px 48px"><div class="dx-tr h"><span>${phrase`Action type`}</span><span>${phrase`Affects`}</span><span>${phrase`Approval`}</span><span>${phrase`External effects`}</span><span>${phrase`Timeout`}</span><span>${phrase`Version`}</span><span></span></div>${items.map(d=>`<div class="dx-tr"><span><a href="#/actions?a=${encodeURIComponent(d.id)}${d.archived?'&archived=true':''}"><strong>${esc(d.displayName||d.id)}</strong></a></span><span>${esc(d.affectedTypes.map(typeLabel).join(', '))}</span><span>${esc(d.approval)}</span><span>${esc(d.externalEffects)}</span><span>${d.timeoutSeconds}s</span><span>${esc(d.version)}</span><span>${d.canArchive?resourceMenuButton({action:'aqDefinitionMenu',id:d.id,name:d.displayName||d.id}):''}</span></div>`).join('')}</div>`:empty(phrase('No action types'),phrase('No action definition is published for you yet.'));
// Summary of the proposal, such as the Approvals box: the changes proposed by the display name ("Status: Borrowed"); without change, the Action name.
const proposalSummary=p=>(p.effects||[]).slice(0,3).map(e=>`${propertyLabel(e.target.typeId,e.property)}: ${e.value===null||e.value===undefined?'—':valueText(e.target.typeId,e.property,e.value)}`).join(', ')||actionLabel(p.definition);
const proposals=(items,l,u)=>items.length?`<div class="dx-table" style="--cols:minmax(180px,1.6fr) minmax(180px,1.4fr) 110px 120px 140px 48px"><div class="dx-tr h"><span>${phrase`Proposal`}</span><span>${phrase`Action type`}</span><span>${phrase`Proposed by`}</span><span>${phrase`State`}</span><span>${phrase`Expires`}</span><span></span></div>${items.map(p=>`<div class="dx-tr"><span><a href="#/actions?p=${encodeURIComponent(p.id)}"><strong>${esc(proposalSummary(p))}</strong></a></span><span>${esc(actionLabel(p.definition))}</span><span>${esc(proposerText(p))}</span><span>${stateBadge(p.state)}</span><span>${when(p.expiresAt)}</span><span>${p.canArchive?resourceMenuButton({action:'aqProposalMenu',id:p.id,name:proposalSummary(p),disabled:!!u.busy}):''}</span></div>`).join('')}</div>`:empty(l===undefined?'':phrase('Nothing here'),phrase('There are no proposals in this list.'));

function definition(u,id){
 const d=(u.lists.types?.items||[]).find(x=>x.id===id)||u.archivedDefinition?.item;
 if(u.archivedDefinition?.status==='loading')return `<div class="dx-page">${skeleton(phrase('Loading action type'))}</div>`;
 if(!d)return `<div class="dx-page">${u.lists.types?.status==='loading'?skeleton(phrase('Loading')):empty(phrase('Action type not found'),phrase('It does not exist or you cannot read it.'),`<a class="btn" href="#/actions">${phrase`Back to actions`}</a>`)}</div>`;
 return `<div class="dx-page"><nav class="dx-crumbs"><a href="#/actions">${phrase('Actions##ontology')}</a><span aria-hidden="true">›</span><strong>${esc(d.displayName||d.id)}</strong></nav>${head(d.displayName||d.id,{icon:'bolt',sub:phrase`Action type · v${esc(d.version)}`,actions:d.canArchive?`<button class="btn" data-a="aqDefinitionLifecycle" data-id="${esc(d.id)}">${d.archived?dt.restore:dt.delete}</button>`:''})}${kv([[phrase('Approval'),esc(d.approval==='human'?phrase('A person must approve every proposal'):phrase('Approved by policy'))],[phrase('External effects'),esc(d.externalEffects)],[phrase('Timeout'),d.timeoutSeconds+' s'],[phrase('Affected types'),d.affectedTypes.map(t=>`<a href="${objectTypeHref(t,'actions')}">${esc(t)}</a>`).join(', ')],[phrase('Policy version'),esc(d.policyVersion)]])}<h2 class="dx-label">${phrase`Parameters`}</h2>${d.inputs.length?`<div class="dx-table" style="--cols:minmax(160px,2fr) 120px 100px"><div class="dx-tr h"><span>${phrase`Name`}</span><span>${phrase`Type`}</span><span>${phrase`Required`}</span></div>${d.inputs.map(c=>`<div class="dx-tr"><span>${esc(c.name)}</span><span>${esc(phrase(c.type))}</span><span>${c.nullable===false?phrase('Yes'):phrase('No')}</span></div>`).join('')}</div>`:`<p class="dx-mute">${phrase`No parameters.`}</p>`}<h2 class="dx-label">${phrase`Writable properties`}</h2><div class="dx-table" style="--cols:minmax(140px,1fr) minmax(140px,1fr) 120px 120px"><div class="dx-tr h"><span>${phrase`Object type`}</span><span>${phrase`Property`}</span><span>${phrase`Owner`}</span><span>${phrase`Effect`}</span></div>${d.writable.map(w=>`<div class="dx-tr"><span>${esc(w.typeId)}</span><span>${esc(w.property)}</span><span>${esc(w.owner)}</span><span>${esc(w.effect)}</span></div>`).join('')}</div></div>`;
}

// What this person can do with the proposal and why, from the server's own lists (approbable now, mine, decisions).
function standing(d){
 const p=d.proposal;if(p.archived){const blocked={ok:false,why:pt.archivedInfo};return {approve:blocked,invoke:blocked};}const approved=d.approvals.find(a=>a.state==='approved'),pending=p.state==='preview';
 const approve=pending?(d.canApprove?{ok:true}:{ok:false,why:d.isMine?phrase('You proposed this. If the action type requires separation of duties, another person must approve it; the server did not offer it to you.'):phrase('You cannot approve this proposal: it is not in your approval queue (missing read or approve permission, or the preview changed).')}):{ok:false,why:phrase`This proposal is ${(STATE[p.state]||[p.state])[0].toLowerCase()}; it can no longer be decided.`};
 // The server accepts the invocation only from the person who approved it, while the approval is still valid.
 let invoke={ok:false,why:phrase('Approve the proposal first.')};
 const lapsed=d.approvals.find(a=>a.state==='expired');
 if(d.invocation)invoke={ok:false,why:phrase('This proposal was already invoked (')+d.invocation.state+phrase('); an approval is used once.')};
 else if(!approved&&lapsed)invoke={ok:false,why:phrase('The approval expired')+(lapsed.expiresAt?' on '+when(lapsed.expiresAt):'')+'. Nothing can be invoked from it; propose the action again.'};
 else if(approved){
  const mine=approved.subjectId===me(),expired=Number.isFinite(Date.parse(approved.expiresAt))&&Date.parse(approved.expiresAt)<=Date.now();
  invoke=!mine?{ok:false,why:phrase('Only the person who approved this proposal can invoke it.')}:expired?{ok:false,why:phrase('Your approval expired on ')+when(approved.expiresAt)+'. Nothing can be invoked from it; propose the action again.'}:p.state==='approved'?{ok:true}:{ok:false,why:phrase('The approval no longer matches the proposal.')};
 }
 if(d.stale){approve.ok=false;approve.why=phrase('An object read by this proposal changed. This preview expired; propose again.');invoke={ok:false,why:approve.why};}
 return {approve,invoke,approved};
}
const effectsBox=effects=>effects?.length?`<section class="dx-box"><h3>${AFX.receiptTitle}</h3>${effects.map(e=>`<div class="ar-property"><strong>${esc(e.label)}</strong><span>${badge(AFX.states[e.state]||e.state,e.state==='delivered'?'green':e.state==='failed'||e.state==='not_queued'?'red':'gray')} ${esc(e.destinationType||'')} · ${phrase`${e.attempts} attempt${e.attempts===1?'':'s'}`}${e.sends>1?' · '+phrase`sent ${e.sends} times`:''}<br><small class="dx-mute">${esc(e.summary)}</small></span>${e.canResend?`<button class="btn dx-sm" data-a="aqResend" data-id="${esc(e.id)}">${AFX.resend}</button>`:''}</div>`).join('')}</section>`:'';
function proposal(u){
 const d=u.detail;
 if(d.status==='loading')return `<div class="dx-page">${skeleton(phrase('Loading proposal'))}</div>`;
 if(d.status==='error')return `<div class="dx-page">${empty(phrase('Unable to load this proposal'),d.error,`<a class="btn" href="#/actions?tab=pending">${phrase`Back to the queue`}</a>`)}</div>`;
 const p=d.proposal,s=standing(d),busy=u.busy;
 // Titles of the read objects and display name of the parameters (of the definition this session reads; without it, the technical name).
 const titles=Object.fromEntries((d.records||[]).map(r=>[r.id,recordTitle(r)])),params=Object.fromEntries((definitionOf(p.definition)?.parameters||[]).map(x=>[x.name,parameterLabel(x)]));
 const note=u.note?`<div class="dx-banner ${u.note.ok?'ok':'warn'}" role="${u.note.ok?'status':'alert'}"><span>${esc(u.note.text)}</span></div>`:'';
 const reason=(x)=>x.ok?'':`<p class="dx-mute">${esc(x.why)}</p>`;
 const receipt=d.invocation?.receipt;
 const inv=d.invocation?`<section class="dx-box"><h3>${phrase`Execution receipt`}</h3>${kv([[phrase('Invocation'),esc(d.invocation.id)],[phrase('State'),esc(d.invocation.state)],[phrase('Committed at'),when(receipt?.committedAt)],[phrase('Transaction'),esc(receipt?.transactionId||'—')],[phrase('Written objects'),(receipt?.changedObjects||[]).map(o=>esc(titles[o.objectId]||o.objectId)).join(', ')],[phrase('Audit event'),esc(receipt?.auditEventId||'—')]])}</section>${effectsBox(d.invocation.effects)}`:'';
 return `<div class="dx-page"><nav class="dx-crumbs"><a href="#/actions">${phrase('Actions##ontology')}</a><span aria-hidden="true">›</span><strong>${esc(actionLabel(p.definition))}</strong></nav>${head(actionLabel(p.definition),{icon:'bolt',sub:`${phrase`Proposal for`} <a href="#/actions?a=${encodeURIComponent(p.definition)}">${esc(actionLabel(p.definition))}</a> · ${phrase`proposed by ${esc(proposerText(p))}`}${p.createdAt?' · '+when(p.createdAt):''}`,actions:stateBadge(d.stale?'expired':p.state)+(p.canArchive?`<button class="btn" data-a="aqProposalLifecycle" data-id="${esc(p.id)}" ${busy?'disabled':''}>${p.archived?pt.restore:pt.delete}</button>`:'')})}${note}${d.stale?`<div class="dx-banner warn" role="alert">${phrase`An object read by the proposal changed. The preview expired; propose again.`}</div>`:''}<p class="dx-mute">${phrase`Nothing is written before approval and apply. A change to any object read invalidates the proposal. Tess can propose, never approve.`}</p>${kv([[phrase('Expires'),when(p.expiresAt)],[phrase('Preview'),esc(short(p.previewDigest))],[phrase('Input'),esc(short(p.inputDigest))],[phrase('Batch entries'),String(p.inputs?.length||1)],...(p.functionRuns?.length?[[phrase('Calculated by Function'),[...new Set(p.functionRuns.map(r=>esc(AFX.ranFunction(r.functionId,r.version,r.edits))))].join('<br>')]]:[]),[phrase('Decisions'),d.approvals.length?d.approvals.map(a=>`${stateBadge(a.state)} ${a.subjectId===me()?phrase('you'):esc(personLabel(a.subjectId))} · ${when(a.decidedAt)}`).join('<br>'):phrase('None yet')]])}<h2 class="dx-label">${phrase`Input`}</h2>${actionInput(p,{titles,params})}<h2 class="dx-label">${phrase`Preview of the final changes`} <span class="dx-count">${p.edits?.length??p.effects.length}</span></h2>${actionPreview(p,d.before,titles)}<h2 class="dx-label">${phrase`Objects read`} <span class="dx-count">${p.readSet.length}</span></h2><p>${p.readSet.map(o=>objectLink(o,titles)).join(' · ')}</p><h2 class="dx-label">${phrase`Decision`}</h2><div class="dx-btnrow"><button class="btn primary" data-a="aqApprove" ${s.approve.ok&&!busy?'':'disabled'}>${busy==='approve'?phrase('Approving…'):phrase('Approve')}</button><button class="btn dx-danger" data-a="aqReject" ${s.approve.ok&&!busy?'':'disabled'}>${busy==='reject'?phrase('Rejecting…'):phrase('Reject')}</button><button class="btn" data-a="aqReload" ${busy?'disabled':''}>${phrase`Reload proposal`}</button></div>${reason(s.approve)}<h2 class="dx-label">${phrase`Apply`}</h2><div class="dx-btnrow"><button class="btn primary" data-a="aqInvoke" ${s.invoke.ok&&!busy?'':'disabled'}>${busy==='invoke'?phrase('Applying…'):phrase('Apply action')}</button></div>${reason(s.invoke)}${inv}</div>`;
}
// The tab row and the pages that the approved Actions screen does not have (approval queue, proposals, decisions).
// The "Action types" tab is the approved list and editor, fed with the real definitions.
export function pageActionsReal(original){
 const u=actionsState(),p=S.ui.params||{};
 if(p.draft)return actionRulesEditor(null);
 if(p.p)return u.detail?proposal(u):`<div class="dx-page">${skeleton(phrase('Loading proposal'))}</div>`;
 if(p.a&&p.archived==='true')return definition(u,p.a);
 if(p.a){const d=realState.definitions.find(x=>x.id===p.a);return d?.rules?actionRulesEditor(d):original();}
 const tab=['mine','archived','archivedTypes'].includes(p.tab)?p.tab:'types';
 const tabBar=`<div class="dx-page" style="padding-bottom:0"><nav class="dx-tabs" role="tablist" aria-label="${phrase`Sections`}">${TABS.map(([k,l])=>`<button role="tab" class="${k===tab?'on':''}" aria-selected="${k===tab}" data-a="aqTab" data-value="${k}">${l}${u.lists[k]?.status==='ready'?`<span class="dx-count">${u.lists[k].items.length}</span>`:''}</button>`).join('')}</nav></div>`;
 if(tab==='types')return tabBar+original();
 const body=tab==='archivedTypes'?listOf(u,'archivedTypes',types):listOf(u,tab,(items,l)=>proposals(items,l,u));
 return tabBar+`<div class="dx-page">${head(tab==='mine'?phrase('My proposals'):tab==='archived'?pt.archivedList:dt.archivedList,{icon:'bolt',sub:phrase('A person approves and applies; four eyes requires a different proposer.'),actions:tab==='archivedTypes'?`<button class="btn" data-a="aqTab" data-value="types">${dt.showActive}</button>`:`<button class="btn primary" data-a="aqPropose" ${isProposing()?'disabled aria-busy="true"':''}>${isProposing()?phrase('Loading…'):phrase('Propose an action')}</button>`})}<div class="dx-bar-row">${searchBox(u.query,phrase('Search'),'aqSearch','aq-q')}</div>${body}</div>`;
}
