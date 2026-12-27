// Retired prototype shortcuts. Never report a synthetic run or save as successful.
import {EVALUATIONS as T} from '../core/evaluation-strings.js';
import {E} from '../services/dx-evals.js';
import {render} from '../shell/render.js';
import {toast} from './dx-dialog.js';
export const ROUTES=['AUTOMATED','USER ACTION REQUIRED'];
export const openCaseForm=()=>toast(T.requireReal);
export const EVA={
  dxEvMode(el){if(['fn','ag'].includes(el.dataset.kind)){E().open[el.dataset.kind]=el.dataset.value==='evals';render();}},
  dxEvNew:openCaseForm,dxEvEdit:openCaseForm,dxEvDel:openCaseForm,
  dxEvRunOne:openCaseForm,dxEvRunAll:openCaseForm,dxEvCompare:openCaseForm,dxEvClear:openCaseForm,
};
export const EVI={dxEvModel:openCaseForm};
