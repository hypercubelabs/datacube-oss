import {phrase} from '../core/i18n.js';
export const playgroundText=Object.freeze({
 empty:phrase('No authorized text models are available. Ask a workspace administrator to configure a model and routing policy in AI Gateway.'),
 memory:phrase('Chat history stays in memory until you leave this page. The server records the invocation, response and usage for audit.'),
 pending:phrase('The result is not confirmed yet. Try again to check the same request without sending another model call.'),
 stopped:phrase('Stop requested. Checking whether the model call finished before cancellation…'),
 noReceipt:phrase('No readable receipt is available for that request. Stop was requested; the provider outcome is unconfirmed. You can send a new request explicitly.'),
 blocked:phrase('Blocked by AI Guardrails.'),blockedPii:phrase('Blocked by AI Guardrails (PII).'),blockedSafety:phrase('Blocked by AI Guardrails (safety).'),guardrailUnavailable:phrase('AI Guardrails could not check this request, so nothing was sent. Try again.'),
 failed:phrase('The model call did not complete. Review the invocation receipt before sending a new request.'),
 completedBeforeStop:phrase('The model completed before the stop was confirmed.'),
 unavailable:phrase('Unable to load the available models.'),
 noTools:phrase('Tools and files are unavailable for these manual model calls.'),
 modelInfo:phrase('Authorized workspace model. Availability and access are checked again for every request.'),
 receipt:phrase('Invocation receipt'),input:phrase('input tokens'),output:phrase('output tokens'),notMeasured:phrase('Not measured'),
 historyLimit:phrase('Clear chat history before sending more messages.'),
 longResponse:phrase('A previous response is too long for another turn. Clear chat history to continue.'),
 contextLimit:phrase('The conversation exceeds this model’s context window. Clear chat history or choose a model with more context.'),
 requestedUnavailable:phrase('The requested model is unavailable or you no longer have access to it. Open Playground without this link to choose another model.'),
});
