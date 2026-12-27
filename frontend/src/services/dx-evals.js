// Retired prototype adapter. Real evaluations use evaluations-api.js.
// Keep imports compatible without creating cases, runs, costs or local business state.
import {EVALUATIONS as T} from '../core/evaluation-strings.js';
const presentation={open:{fn:false,ag:false},model:{},busy:false};
export const E=()=>presentation;
const unsupported=()=>{throw new Error(T.requireReal);};
export const casesOf=()=>[];
export const runsOfTarget=()=>[];
export const mutateEvals=unsupported;
export const saveCase=unsupported;
export const removeCase=unsupported;
export const clearRuns=unsupported;
export const nameTaken=()=>false;
export const baseModel=()=>null;
export const modelList=()=>[];
export const shortModel=value=>String(value??'');
export const profile=unsupported;
export const runCase=unsupported;
export const runModel=unsupported;
export const lastResult=()=>null;
export const latestByModel=()=>[];
export const usd=()=>T.unavailable;
export const secs=ms=>Number.isFinite(ms)?T.millis(ms):T.unavailable;
