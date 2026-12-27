import {phrase} from './i18n.js';
export const LIFECYCLE_TEXT=Object.freeze({
 delete:phrase('Delete'),cancel:phrase('Cancel'),categoryTitle:phrase('Delete category'),categoryDone:phrase('Category deleted'),
 actions:phrase('Actions'),actionsFor:name=>phrase`Actions for ${name}`,restore:phrase('Restore'),showArchived:phrase('Show archived'),showActive:phrase('Show active'),archived:phrase('Archived'),
 categoryConfirm:name=>phrase`Delete “${name}”? Empty categories are archived. Categories that still contain markings cannot be deleted.`,
 categoryUsed:phrase('This category still contains markings. Delete its unused markings first.'),
 trashTitle:phrase('Delete'),trashConfirm:name=>phrase`Move “${name}” to Trash? You can restore it from Workspace Trash. Published outputs and execution records are kept.`,
 trashed:phrase('Moved to Trash'),activeRuns:phrase('This preparation has an active execution, or its execution state could not be verified. Check Runs and try again after it finishes.'),
 functionTitle:phrase('Delete function'),functionConfirm:name=>phrase`Delete “${name}”? Only functions without consumers or active executions can be deleted. Unsaved draft changes will be discarded. Published records and audit history are retained.`,
 functionUsed:phrase('This function is used by other resources. Remove those references before deleting it.'),functionRunning:phrase('This function has an active execution. Wait for it to finish before deleting it.'),functionDeleted:phrase('Function deleted'),
});
