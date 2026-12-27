import {phrase} from '../core/i18n.js';
import {change, request} from '../real/api.js';

const root = '/v1/tess/connection';
export const tessAccountStatus = async signal => (await request(root, {signal})).body.connected;
export const disconnectTess = () => change(root, {method:'DELETE'});

export async function connectTess(returnTo) {
  const {body} = await change(root+'/start', {body:{returnTo},fresh:true});
  const url = new URL(body.url);
  if (url.origin !== 'https://tess.hypercubelabs.xyz' || url.pathname !== '/connect') throw new Error(phrase('Invalid Tess approval address.'));
  location.assign(url.href);
}

export function takeTessReturn() {
  const callback = location.pathname;
  if (!/^\/tess\/connect\/callback\/[a-f0-9]{64}$/.test(callback)) return null;
  const q = new URLSearchParams(location.search);
  history.replaceState(null, '', '/#/settings?section=workspace-tess');
  return {callback, state:q.get('state'), code:q.get('code'), error:q.get('error')};
}

export async function finishTess(returned) {
  return (await change(root+'/finish', {body:returned, fresh:true})).body;
}
