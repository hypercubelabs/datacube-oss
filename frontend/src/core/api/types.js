// Types of contract v1 used by the customer, imported from platform/contracts-ts (only types: nothing from here runs).
// JavaScript of the app does not matter TypeScript; editors read these typesefs through JSDoc comments.

/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').Session} Session */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').Principal} Principal */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').PolicyDecision} PolicyDecision */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').PolicyCheck} PolicyCheck */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').ResourceRef} ResourceRef */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').SnapshotRef} SnapshotRef */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').DatasetVersion} DatasetVersion */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').PipelineVersion} PipelineVersion */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').ExecutionRequest} ExecutionRequest */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').Run} Run */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').Attempt} Attempt */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').CancelRequest} CancelRequest */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').SavedQuery} SavedQuery */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').QueryRequest} QueryRequest */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').ResultPage} ResultPage */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').LogicalSchema} LogicalSchema */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').TypedValue} TypedValue */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').ConnectorSpec} ConnectorSpec */
/** @typedef {import('../../../../platform/contracts-ts/src/index.ts').Problem} Problem */

/**
 * * Provisional operations: the v1 contract still has no route for them (file sending, quarantine, drift, resume,
 * listings). Only the demo mode responds; the server connection (DAT-49) decides the final contract. @typedef
 * {{id:string,fileName:string,size:number,format:'csv'|'parquet',digest:string,dataset:string,
 * state:'published'|'drift_pending'|'duplicate'|'discarded',createdAt:string,subjectId:string,
 * rows:{total:number|null,accepted:number|null,quarantined:number|null},quarantine:Array<{line:number,reasons:Array<{column:string,code:string,message:string}>,sample:Record<string,string>}>,
 * datasetVersion:string|null,schemaVersion:string|null,drift:null|{changes:Array<{column:string,kind:string,before:string|null,after:string|null,compatible:boolean}>,options:{evolve:boolean,newVersion:boolean,reject:boolean}},
 * duplicateOf:string...null,decision:string...null,note:string,contentSource:string}IngestionReceipt
 */
export {};
