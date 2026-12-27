// Dispatcher extension points for file intake (DAT-38). Dispatcher does not know what a "send" is: who sets up the composition (main.ts) delivers two
// ports, and without them nothing changes to the runes of before.
//   FileSource run input files, read from the staging with the SHA-256 checked, which go to the sandbox after the job JSON (`read_file`);
//   ResultSink the JSON result of the function, delivered before the commit (intake guard the validation report on the receipt of the shipment).
// The refusals (FileRefused, ResultRejected) are those of @datacube/ingestion: the dispatcher recognizes them by the class.
import type { ExecutionSpec } from '../../../platform/contracts-ts/src/generated/types.ts';
import type { InputScope } from './inputs.ts';

export { FileRefused, ResultRejected } from '../../../platform/ingestion/src/hooks.ts';
export type { ParquetRowsFn } from '../../../platform/ingestion/src/hooks.ts';

export interface FileSource {
  /** Run input files (name -> bytes already checked), or null if run has no file. Launch FileRefused; any other error is infrastructure. */
  read(scope: InputScope, spec: ExecutionSpec): Promise<Record<string, Buffer> | null>;
}

export interface ResultSink {
  /** Receives function result before commit. Launches ResultRejected or infrastructure error (retry). Repeating with the same result needs to be innocuous. */
  accept(scope: InputScope, spec: ExecutionSpec, value: unknown): Promise<void>;
}
