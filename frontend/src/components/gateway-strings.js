import {phrase} from '../core/i18n.js';
export const gatewayText=Object.freeze({
 scope:phrase('Model services use the models and routing policies registered in this workspace.'),
 clone:phrase('Reuse an authorized model and its policy restrictions. Credentials stay with the existing provider.'),
 empty:phrase('No authorized destinations are available. Register an external model or choose another authorized destination in Datacube AI Gateway.'),
 sample:phrase('Only invocation receipts you can read are counted. This sample scans up to 1,000 recent invocations in the last seven days.'),
 notMeasured:phrase('Not measured'),noImports:phrase('No automatic model imports.'),
 unsupported:phrase('Rate limits, inference tables and guardrails are unavailable for these services.'),
 unavailable:phrase('This service is unavailable or you no longer have access to it.'),
 uncertain:phrase('The result is unconfirmed. Try again repeats the same command safely.'),
 name:phrase('Use up to 110 letters, numbers, dots, colons, hyphens or underscores, starting with a letter or number.'),
 region:phrase('Enter the provider’s region label, for example us or eu.'),
 key:phrase('Paste the API key as one line without spaces.'),
 endpoint:phrase('Enter an HTTPS base URL without a username, password, query or fragment.'),
 denied:phrase('You do not have permission to manage this service.'),
 conflict:phrase('The service or its source changed. Reload and try again.'),
 saved:phrase('The provider was saved. Its key remains in the secrets vault.'),
 createModel:phrase('Create Model Service'),createProvider:phrase('Create Model Provider Service'),
});
