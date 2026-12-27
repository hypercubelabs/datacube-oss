import {phrase} from '../core/i18n.js';
import {request} from '../real/api.js';
export {segment} from '../real/api.js';
export function trackingRequest(path,options){if(!path.startsWith('/v1/tracking/'))throw new Error(phrase('Invalid tracking request.'));return request(path,options);}
