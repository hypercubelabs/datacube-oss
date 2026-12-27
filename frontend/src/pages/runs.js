import {pageRunsView} from '../components/runs-view.js';
import {runsState} from '../actions/runs.js';
import {setPageObject} from '../core/page-title.js';
export function pageRuns(){const u=runsState();setPageObject(u.detail?.run?.name);return pageRunsView(u);}
