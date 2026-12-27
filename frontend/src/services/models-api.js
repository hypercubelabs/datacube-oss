import {phrase} from '../core/i18n.js';
import {request} from '../real/api.js';
export {segment} from '../real/api.js';
/** HTTP port of the ML owner; no status, storage or demo templates. */
export function modelRequest(path,options){
 if(!path.startsWith('/v1/registered-models'))throw new Error(phrase('Invalid model request.'));
 return request(path,options);
}
