import {phrase} from '../core/i18n.js';
import {request} from '../real/api.js';
export {segment} from '../real/api.js';
export const documentAgentRequest=(path,options)=>{if(!path.startsWith('/v1/document-agents'))throw Error(phrase('Invalid document agent request.'));return request(path,options);};
