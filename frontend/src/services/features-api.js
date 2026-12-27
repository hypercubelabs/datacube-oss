import {phrase} from '../core/i18n.js';
import {request} from '../real/api.js';
export {segment} from '../real/api.js';
export function featureRequest(path,options){if(!path.startsWith('/v1/features'))throw Error(phrase('Invalid feature request.'));return request(path,options);}
