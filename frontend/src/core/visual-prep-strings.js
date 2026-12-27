import {phrase} from './i18n.js';
export const VISUAL_PREP_TEXT=Object.freeze({
 historyRuns:phrase('Run history'),historyEmpty:phrase('No runs to show.'),historyMore:phrase('Load more runs'),historyRefresh:phrase('Refresh runs'),historyShowArchived:phrase('Show archived runs'),historyShowActive:phrase('Show active runs'),historyDeleteTitle:phrase('Delete run from History'),historyRestoreTitle:phrase('Restore run to History'),historyDeleteText:id=>phrase`Delete run “${id}” from History? Its execution record, output table and lineage will be kept.`,historyRestoreText:id=>phrase`Restore run “${id}” to History? The run will not execute again.`,historyDeleted:phrase('The run was deleted from History.'),historyRestored:phrase('The run was restored to History.'),historyRunning:phrase('This run is still active. Wait for completion or cancel it before deleting it from History.'),historyPermission:phrase('Only the preparation owner or a workspace admin can change its History.'),historyChanged:phrase('History changed. Refresh the runs and try again.'),historyUnavailable:phrase('The History entry is unavailable or you no longer have access to it.'),

 destinationUnavailable:phrase('The output table is no longer available. Choose a different output table, apply the change and save before running again.'),
 chooseOutput:phrase('Choose output'),runId:phrase('Run ID'),
 destination:phrase('Output table (catalog.schema.table)'),
 outputHelp:phrase('Run all publishes this table in Catalog. Existing tables from other preparations cannot be overwritten.'),
 saved:phrase('Preparation saved'),
 preview:phrase('Preview ready. Saved preparation and output tables were not changed.'),
 completed:phrase('Run completed. The output table is available in Catalog.'),
 canceled:phrase('Cancellation requested. Check History for the final state.'),
 stopping:phrase('Requesting cancellation. Waiting for the final run state…'),
 stoppedBeforeRun:phrase('Stopped before a run was accepted.'),
 cancelConfirmed:phrase('The run was canceled.'),
 completedBeforeCancel:phrase('The run completed before cancellation could take effect.'),
 cancelUnknown:phrase('Cancellation was not confirmed. Check History or Runs before starting another run.'),
 stillRunning:phrase('This run is still in progress. Check Runs or History for its result.'),
 runFailed:phrase('The run did not complete. Open Runs to inspect it.'),
 catalogNotice:phrase('Recipes and output tables are saved in Catalog. Preview shows up to 100 rows.'),
 capacity:phrase('Compute is busy. Try Run all again shortly.'),
 wait:phrase('Wait for the current operation to finish.'),
 unsupportedOutput:phrase('This output contains a type that cannot be published yet. Use integers, strings, booleans, dates, UTC timestamps, binary values, or decimals with up to 18 digits.'),
});
