import {pagePipeline} from './pipeline.js';
import {isPipelineRoute,pipelineState} from '../actions/pipeline.js';
import {S} from '../core/store.js';
import {jobsList} from '../components/jobs-list.js';
import {jobDetail} from '../components/job-detail.js';
import {jobsState} from '../actions/jobs.js';
import {jobDetailState} from '../actions/job-details.js';
import {runsState} from '../actions/runs.js';
import {runDetail} from '../components/runs-view.js';
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {setPageObject} from '../core/page-title.js';
// Job execution details page (#/jobs-and-pipelines?id=<job>&run=<execution>), as in the reference: path back to the job.
function jobRunPage(){const p=S.ui.params,job=jobDetailState().job,name=job?.id===p.id?job.name:p.id;return `<section class="jobs-list-page job-run-page"><nav class="breadcrumbs" aria-label="${esc(t('navigation.breadcrumb'))}"><a class="text-link" href="#/jobs-and-pipelines">${esc(t('nav.Jobs & Pipelines'))}</a> › <a class="text-link" href="#/jobs-and-pipelines?id=${encodeURIComponent(p.id)}&amp;tab=Runs">${esc(name||p.id)}</a></nav>${runDetail(runsState(),{page:true})}</section>`;}
export function pageJobs(){if(isPipelineRoute(S.ui.params))return pagePipeline(pipelineState());if(S.ui.params.create==='ingestion'){// Ingestion pipeline: the reference product opens Data Ingestion (Add data); the old address leads there.
  if(typeof location!=='undefined')queueMicrotask(()=>{if(S.ui.route==='jobs-and-pipelines'&&S.ui.params.create==='ingestion')location.replace('#/data-ingestion');});return '';}
 const u=jobsState(),o=S.ui.overlay,menus=field=>({[field]:true});
 if(S.ui.route!=='runs'&&S.ui.params.id&&S.ui.params.run)return setPageObject(jobDetailState().job?.name),jobRunPage();
 if(S.ui.route!=='runs'&&(S.ui.params.create==='job'||S.ui.params.id)){const d=jobDetailState();if(d.supported!==false)return setPageObject(d.job?.name),jobDetail({job:d.job,status:d.status,ui:d,notebooks:d.notebooks,runs:d.runs});}
 if(S.ui.route!=='runs'&&(S.ui.params.create||S.ui.params.id))return `<section class="jobs-list-page jobs-unavailable-view"><a class="text-link" href="#/jobs-and-pipelines">${esc(t('nav.Jobs & Pipelines'))}</a><h1>${esc(t('jobs.configurationUnavailable'))}</h1></section>`;
 const listMenus=o?.type==='jobsCreate'?{create:true}:o?.type==='jobsPicker'?menus(o.field):{};return jobsList({status:u.status,items:u.items,ui:{...u,menus:listMenus}});
}
