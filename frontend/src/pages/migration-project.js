import {esc} from '../core/utils.js';
import {intlLocale,t} from '../core/i18n.js';
const options=(values,current)=>values.map(value=>`<option ${value===current?'selected':''}>${esc(value)}</option>`).join('');
const dialects=['T-SQL','Snowflake','Redshift','Oracle','BigQuery','Teradata','PostgreSQL','MySQL'];
const disabled=value=>value?'disabled':'';
const href=row=>'#/migration-project?project='+encodeURIComponent(row.id)+(row.deletedAt?'&trash=1':'');
const issueKey=code=>({parse_error:'migration.parseError',unsupported_statement:'migration.unsupportedStatement',unsupported_conversion:'migration.unsupportedConversion',output_limit:'migration.outputLimit'})[code]||'migration.failed';
const statusKey=state=>({queued:'migration.queued',running:'migration.running',succeeded:'migration.completed',failed:'migration.failed'})[state]||'migration.failed';
function report(r){
 if(!r)return '';
 return `<section class="mg-file" aria-live="polite"><h2>${t('migration.report')}</h2><p>${t(statusKey(r.state))}</p>${r.result?.issues?.length?`<ul>${r.result.issues.map(x=>`<li>${t(issueKey(x.code))}${x.line?` · ${t('migration.position',{line:x.line,column:x.column})}`:x.statement?` · #${esc(x.statement)}`:''}</li>`).join('')}</ul>`:''}${r.result?.statements?.length?`<ul>${r.result.statements.map(x=>`<li>#${esc(x.index)} · ${esc(x.kind)}${x.tables.length?' · '+esc(x.tables.join(', ')):''}</li>`).join('')}</ul>`:''}${r.result?.sql?`<pre>${esc(r.result.notebook||r.result.sql)}</pre><button class="btn" data-a="mgDownload">${t('migration.download')}</button>`:''}</section>`;
}
export function pageMigrationProject(u){
 if(!u||u.status==='loading')return `<section class="mg-page" aria-busy="true"><p role="status">${t('migration.loading')}</p></section>`;
 if(u.status!=='ready'||!u.draft)return `<section class="mg-page"><p role="alert">${esc(u.error||t('migration.unavailable'))}</p><button class="btn" data-a="mgRetry">${t('migration.reload')}</button></section>`;
 const {project:p,draft:d}=u,trash=!!p?.deletedAt,locked=trash||u.busy;
 return `<section class="mg-page"><header><a href="#/migration-project?new=1">${t('migration.projects')}</a><h1>${esc(p?.name||t('migration.new'))}</h1><div class="mg-actions"><button class="btn" data-a="mgRetry" ${disabled(u.busy)}>${t('migration.reload')}</button>${trash?`<button class="btn" data-a="mgRestore" ${disabled(u.busy)}>${t('migration.restore')}</button>`:`<button class="btn primary" data-a="mgSave" ${disabled(locked)}>${t('migration.save')}</button>${p?`<button class="btn" data-a="mgTrash" ${disabled(locked)}>${t('migration.trash')}</button>`:''}`}</div></header>
 <p class="mg-notice">${t('migration.notice')}</p>${u.error?`<p role="alert">${esc(u.error)}</p>`:''}
 <fieldset class="mg-form" ${disabled(locked)}><legend>${t('migration.settings')}</legend><label>${t('migration.name')}<input data-in="mgField" data-field="name" data-focus="mg-name" value="${esc(d.name)}" maxlength="128"></label>
 <label>${t('migration.folder')}<select data-in="mgField" data-field="parentId">${u.folders.map(f=>`<option value="${esc(f.id)}" ${f.id===d.parentId?'selected':''}>${esc(f.path||f.name)}</option>`).join('')}</select></label>
 <label>${t('migration.dialect')}<select data-in="mgField" data-field="sourceDialect">${options(dialects,d.sourceDialect)}</select></label><label>${t('migration.target')}<select data-in="mgField" data-field="targetFramework">${options(['SQL','Notebooks'],d.targetFramework)}</select></label></fieldset>
 ${p?`<section aria-labelledby="mg-files-title"><header><h2 id="mg-files-title">${t('migration.sources')}</h2><label>${t('migration.upload')} <input type="file" accept=".sql" data-in="mgUpload" ${disabled(locked)}></label></header>
 ${p.sources.map(f=>`<article class="mg-file"><h3>${esc(f.name)}</h3><div class="mg-actions"><button class="btn" data-a="mgAnalyze" data-id="${esc(f.id)}" ${disabled(locked)}>${t('migration.analyze')}</button><button class="btn" data-a="mgAnalyze" data-id="${esc(f.id)}" data-convert="1" ${disabled(locked)}>${t('migration.convert')}</button></div></article>`).join('')||`<p>${t('migration.noSources')}</p>`}</section>
 ${p.analyses.length?`<section><h2>${t('migration.history')}</h2><ul>${p.analyses.map(r=>`<li><button class="btn" data-a="mgReport" data-id="${esc(r.id)}" ${disabled(locked)}>${t(r.convert?'migration.convert':'migration.analyze')} · ${esc(p.sources.find(f=>f.id===r.sourceId)?.name||'')} · ${t(statusKey(r.state))} · ${esc(new Date(r.createdAt).toLocaleString(intlLocale(),{dateStyle:'medium',timeStyle:'short'}))}</button></li>`).join('')}</ul></section>`:''}${report(u.report)}`:`<section><h2>${t('migration.projects')}</h2><ul>${u.items.map(row=>`<li><a href="${href(row)}">${esc(row.name)}</a>${row.deletedAt?` · ${t('migration.inTrash')}`:''}</li>`).join('')}</ul></section>`}</section>`;
}
