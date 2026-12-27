// DAT-126: texts of rules calculated by Function and effects after Approv.
import {phrase} from './i18n.js';
export const AFX = Object.freeze({
  ruleName: phrase('Calculate with Function'),
  ruleHelp: phrase('A published Function calculates the changes. The version is pinned: publishing a newer version never changes this Action.'),
  noFunctions: phrase('No published Function is available to you. Publish a version in Ontology Manager › Functions first.'),
  functionLabel: phrase('Function'), versionLabel: phrase('Pinned version'),
  argumentLabel: name => phrase`Argument · ${name}`,
  chooseFunction: phrase('Choose a Function and a version.'),
  effectsTitle: phrase('Side effects after approval'),
  effectsHelp: phrase('Sent only after the Action is applied. If a message fails, the changes stay and the receipt lets you send it again. Messages go through the notification destinations configured by an admin.'),
  addNotification: phrase('+ Add notification'), effectLabel: phrase('Label'), effectDestination: phrase('Notification destination'),
  noDestinations: phrase('No notification destination is available to you. Ask an admin to create one in Settings.'),
  receiptTitle: phrase('Notifications'), resend: phrase('Resend'),
  ranFunction: (id, version, n) => phrase`${id} · v${version} · ${n} change${n === 1 ? '' : 's'}`,
  states: { delivered: phrase('Delivered'), queued: phrase('Queued'), sending: phrase('Sending'), failed: phrase('Failed'), not_queued: phrase('Not sent') },
});
