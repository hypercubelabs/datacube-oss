import { createHash } from 'node:crypto';
export { systemProtocol } from './protocol.ts';
export { defaultInstructions, legacyDefaultInstructions, previousDefaultInstructions, languageInstruction } from './global.ts';
export { notebookInstructions } from './notebook.ts';
export { chooseReplyLanguage, detectLanguage, detectLanguageRequest, savedReplyLanguage, replyInstruction, replyLanguageOf } from './language.ts';
export type { ReplyLanguage } from './language.ts';
export { automationInstructions } from './automation.ts';
export { memoryInstructions, memoryNotice } from './memory.ts';
export { assistantInstructions } from './assistant.ts';
export { toolGuide, nativeToolGuide, capabilityIndexGuide, proposalToolsGuide } from './tools.ts';
export type { CapabilityIndexItem } from './tools.ts';
export { typedLayers, typedSystem, typedLayerIds, platformLayer, operationLayer, agentLayer } from './typed.ts';
export type { TypedLayer, TypedPromptInput, TypedSurface } from './typed.ts';
export interface PromptStamp { id:string; version:number; digest:string }
/** Digest of the text effectively rendered, without recording content or data of the person. */
export function promptStamp(id:string,body:string,version=1):PromptStamp {
 return {id,version,digest:'sha256:'+createHash('sha256').update(body,'utf8').digest('hex')};
}
