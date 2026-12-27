import {phrase} from '../core/i18n.js';
import {gatewayText as gt} from '../components/gateway-strings.js';
// AI Gateway: create template service (real /explore/model-services/create page), in local version.
import {esc} from '../core/utils.js';
import {gi,raw} from '../components/gw-kit.js';

export const CREATE_MODELS=[
 ['GPT OSS 120B','system.ai.gpt-oss-120b',[4,2,3],'gpt-oss-120b'],
 ['GPT OSS 20B','system.ai.gpt-oss-20b',[3,1,3]],
 ['Qwen3 Next Instruct','system.ai.qwen3-next-80b-a3b-instruct',[2,3,2]],
 ['Qwen3.5 122B A10B','system.ai.qwen35-122b-a10b',[2,4,4]],
 ['Gemma 3 12B','system.ai.gemma-3-12b-it',[1,1,1]],
 ['GTE Large (En)','system.ai.gte_large_en_v1_5',null],
 ['BGE Large (En)','system.ai.bge_large_en_v1_5',null],
 ['Meta Llama 3.1 8B Instruct','system.ai.meta_llama_v3_1_8b_instruct',[3,1,1]],
 ['Meta Llama 3.3 70B Instruct','system.ai.llama_v3_3_70b_instruct',[1,3,1]],
 ['Qwen3 Embedding 0.6B','system.ai.qwen3-embedding-0-6b',null],
 ['Llama 4 Maverick','system.ai.llama-4-maverick',[1,2,2]],
 ['DeepSeek V4 Flash (0731)','system.ai.deepseek-v4-flash-0731',null]
];
const rate=(n,glyph)=>`<span class="gwk-rate" role="img" aria-label="${n}">${[1,2,3,4].map(i=>`<span class="${i<=n?'on':''}">${glyph}</span>`).join('')}</span>`;
const bolt=raw('bolt'),chev=raw('chev2');

export function createPage(u){
 const f=u.createForm||{},q=(f.query||'').toLowerCase();
 const choices=u.modelChoices??CREATE_MODELS;
 const rows=choices.filter(m=>!q||m[0].toLowerCase().includes(q)||m[1].toLowerCase().includes(q));
 const sel=f.model||choices[0]?.[1];
 const chosen=choices.find(m=>m[1]===sel)||choices[0]||['—',''];
 const name=(f.name||'').trim();
 const body=rows.map(m=>`<div class="gwk-crow ${m[1]===sel?'on':''}" role="row" tabindex="0" aria-selected="${m[1]===sel}" data-a="gwCreatePick" data-value="${esc(m[1])}"><div class="gwk-ccell gwk-cname" role="cell"><span class="gwk-ccheck">${m[1]===sel?gi('check'):''}</span><span><span class="gwk-cn">${esc(m[0])}</span><span class="gwk-cid">${esc(m[1])}</span></span></div><div class="gwk-ccell" role="cell">${m[2]?rate(m[2][0],bolt):'—'}</div><div class="gwk-ccell" role="cell">${m[2]?`<span class="gwk-rate cost" role="img" aria-label="${m[2][1]}">${[1,2,3,4].map(i=>`<span class="${i<=m[2][1]?'on':''}">$</span>`).join('')}</span>`:'—'}</div><div class="gwk-ccell" role="cell">${m[2]?rate(m[2][2],chev):'—'}</div></div>`).join('');
 return `<section class="gw-page gwk gwk-create-page"><div class="gwk-create-main"><div class="gwk-create-head"><nav class="gwk-crumbs" aria-label="${phrase`Breadcrumb`}"><a href="#/ai-gateway?tab=models">${phrase`Datacube AI Gateway`}</a>${gi('next')}<a href="#/ai-gateway?tab=models">${phrase`Models`}</a></nav><h1>${phrase`Create Model Service`}</h1></div><div class="gwk-alert gwk-create-alert" role="status">${gi('info')}<span class="gwk-alert-msg"><strong>${phrase`New!`}</strong> <span>${u.live?esc(gt.scope):phrase('Now created in Datacube Catalog. Model services inherit UC permissions, lineage, governance and are available across workspaces.')} <a href="https://datacube.hypercubelabs.xyz/docs/features/models-and-ai-gateway/" target="_blank" rel="noreferrer noopener">${phrase`Learn more`}${gi('ext','sm')}</a></span></span></div><div class="gwk-create-cols"><div class="gwk-create-form">
 <div class="gwk-frow"><span class="gwk-flabel2">${phrase`Name`}</span><div class="gwk-ffields"><div class="gwk-name3"><label><span>${phrase`Catalog`}</span><span class="gwk-select"><span class="gwk-select-face"><span class="gwk-cicon">${gi('catalogBook')}</span><span class="gwk-select-text ph">${phrase`Select a catalog`}</span>${gi('chev')}</span></span></label><label><span>${phrase`Schema`}</span><span class="gwk-select off"><span class="gwk-select-face"><span class="gwk-cicon">${gi('schemaDb')}</span><span class="gwk-select-text ph">${phrase`Select a schema`}</span>${gi('chev')}</span></span></label><label><span>${phrase`Name`}</span><input class="gwk-input" aria-label="${phrase`Model Service name`}" placeholder="${phrase`Enter Model Service name`}" data-in="gwCreateName" data-focus="gw-create-name" maxlength="128" value="${esc(f.name||'')}"></label></div><span class="gwk-note">${phrase`Name cannot be changed after creation.`}</span>${u.createError?`<p class="form-error" role="alert">${esc(u.createError)}</p>`:''}</div></div>
 <div class="gwk-frow"><span class="gwk-flabel2">${phrase`Provider`}</span><div class="gwk-ffields gwk-prov"><button class="gwk-pcard on" role="radio" aria-checked="true"><strong>${u.live?phrase('Registered model'):phrase('Datacube hosted')}</strong><span>${u.live?esc(gt.clone):phrase('Pay-per-token or provisioned throughput models. No credentials required.')}</span><i class="gwk-radio-dot on"></i></button><button class="gwk-pcard" role="radio" aria-checked="false" data-a="gwCreateExternal"><strong>${phrase`External provider`}</strong><span>${phrase`Models from external providers`}</span><i class="gwk-radio-dot"></i></button></div></div>
 <div class="gwk-frow"><span class="gwk-flabel2">${phrase`Destination`}</span><div class="gwk-ffields"><div class="gwk-dest-bar"><span class="gwk-search">${gi('search')}<input type="text" aria-label="${phrase`Search by name`}" placeholder="${phrase`Search by name`}" data-in="gwCreateQuery" data-focus="gw-create-query" value="${esc(f.query||'')}"></span><span class="gwk-seg"><button class="on" aria-pressed="true">${phrase`Pay-per-token`}</button><button aria-pressed="false" data-a="gwCreateTier">${phrase`Provisioned throughput`}</button></span></div><div class="gwk-ctable" role="table" aria-label="${phrase`Models`}"><div class="gwk-crow head" role="row"><div class="gwk-ccell" role="columnheader">${phrase`Name`}</div><div class="gwk-ccell" role="columnheader">${phrase`Speed`}</div><div class="gwk-ccell" role="columnheader">${phrase`Cost`}</div><div class="gwk-ccell" role="columnheader">${phrase`Quality`}</div></div>${body||`<div class="gwk-empty">${phrase`No models match`}</div>`}</div></div></div>
 </div><aside class="gwk-summary"><h2>${phrase`Summary`}</h2><dl><div><dt>${phrase`Model Service name`}</dt><dd>${name?esc(name):phrase('Not set')}</dd></div><div><dt>${phrase`Provider type`}</dt><dd>${u.live?phrase('Registered destination'):phrase('Datacube hosted')}</dd></div><div><dt>${phrase`Destination`}</dt><dd>${esc(chosen[0])}</dd></div><div><dt>${phrase`Capacity`}</dt><dd>${u.live?phrase('Existing provider'):phrase('Pay-per-token')}</dd></div></dl></aside></div><footer class="gwk-create-foot"><button class="btn" data-a="gwCreateCancel">${phrase`Cancel`}</button><button class="btn primary" data-a="gwCreateSubmit" ${u.canCreate&&name&&(!u.live||chosen[1])?'':'disabled'}>${phrase`Create`}</button></footer></div></section>`;
}
