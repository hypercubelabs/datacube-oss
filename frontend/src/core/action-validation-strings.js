import {phrase} from './i18n.js';
export const ACTION_VALIDATION = {
  unavailable:phrase('This action or its objects are not available to you.'),
  changed:phrase('An object or the action type changed. Reload the form and propose again.'),
  notConfirmed:phrase('The proposal was not confirmed.'),
  invalidRequest:phrase('Some values were not accepted. Check the fields and try again.'),
  unavailableParameter:field=>phrase`The object selected for ${field} is not available or cannot be used by this Action. Choose an accessible object of the required type.`,
  required:field=>phrase`Choose a value for ${field}.`,
  invalid:field=>phrase`Check ${field}. The value is not valid for this field.`,
};
