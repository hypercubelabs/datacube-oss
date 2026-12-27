// Reason for failure of a ETL pipeline update (release port), stored in declarative_updates.failure_message and shown on the screen next to the
// code. In English, like the screen. Just quotes the name of the table, budget limits and the reason the runner returned (which does not lead to
// line value); never raw infrastructure message.
import type { Budget, Problem } from '@datacube/contracts-ts';
import type { Refusal } from '@datacube/contracts-ts';

const mib = (bytes: number): string => `${Math.round(bytes / 1024 ** 2 * 10) / 10} MiB`;
const field = (failure: Pick<Problem, 'details'> | undefined, prefix: string): boolean => !!failure?.details?.some(d => d.field.startsWith(prefix));

/** Run of the `table` file ended unsuccessfully: the runner (SQL, types, time) motif when there is; otherwise, the Run Problem. */
export function runFailureMessage(table: string, failure: Problem | undefined, budget: Budget, runnerError?: string, file = `${table}.sql`): string {
  if (runnerError) return runnerError.slice(0, 500);
  if (failure?.message) return `Table ${table}: ${failure.message}`.slice(0, 500);
  switch (failure?.code) {
    case 'lease_expired':
      return `Table ${table} did not finish within the pipeline's time limit of ${budget.timeoutSeconds} seconds.`;
    case 'quota_exceeded':
      if (field(failure, 'run.inputs')) return `An input table of ${table} is larger than an ETL pipeline can read in one run.`;
      if (field(failure, 'run.outputs')) return `The result of ${table} is larger than the pipeline's output limit of ${mib(budget.outputBytes)}.`;
      return `Table ${table} used more memory or CPU than the pipeline's limit (${mib(budget.memoryBytes)} of memory, ${budget.cpuMillis / 1000} seconds of CPU).`;
    case 'policy_revoked':
      return field(failure, 'run.inputs') ? `The pipeline owner can no longer read an input table of ${table}.` : `The pipeline owner can no longer write table ${table}.`;
    case 'forbidden':
      return `Table ${table} tried to write outside its own table.`;
    case 'snapshot_conflict':
      return `Table ${table} was changed by someone else during the update. Start the pipeline again.`;
    case 'invalid_schema':
      if (field(failure, 'run.outputs.schema')) return `The result of ${table} does not match its declared columns.`;
      if (field(failure, 'run.outputs')) return `${file} finished without writing its table.`;
      if (field(failure, 'run.inputs')) return `An input table of ${table} is no longer available (it was dropped or changed). Open the pipeline and save it again.`;
      return `${file} failed while running.`;
    case 'function_error':
      return `${file} failed while running.`;
    case 'dependency_unavailable':
      return `Table ${table} could not run because the compute service was unavailable. Start the pipeline again; if it keeps failing, an administrator should check the compute pool.`;
    default:
      return `Table ${table} failed${failure?.code ? ` (${failure.code})` : ''}.`;
  }
}

/** Refuses to interrupt the coordinator (run submission, access, entries): the sentence of the refusal itself, or one by the code. */
export function refusalMessage(error: Refusal): string {
  if (error.extras?.message) return error.extras.message.slice(0, 500);
  switch (error.code) {
    case 'dependency_unavailable':
      return 'The update could not start a run because no compute was available. Start the pipeline again; if it keeps failing, an administrator should check the compute pool and its capacity.';
    case 'quota_exceeded':
      if (error.details.some(d => d.field.startsWith('body.budget.'))) return "The pipeline's limits (time, memory or output size) are above what the compute pool allows. An administrator should raise the compute pool's limits.";
      return 'The update could not start a run: the workspace reached its limit of compute or of runs in progress. Try again when other runs finish.';
    case 'not_found':
    case 'forbidden':
    case 'policy_revoked':
      return 'The pipeline owner can no longer read an input table or write an output table of this pipeline.';
    case 'snapshot_conflict':
      return 'A table of this pipeline was changed by someone else during the update. Start the pipeline again.';
    case 'capability_unsupported':
      return 'This pipeline uses something the ETL runtime does not support.';
    default:
      return `The update stopped (${error.code}).`;
  }
}
