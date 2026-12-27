import { Refusal } from '@datacube/contracts-ts';
export const maxFileBytes = 16 * 1024 * 1024;
export const maxPartBytes = 1024 * 1024;
export const maxParts = 16;
/** Relative logical path. It is never interpolated in the physical key. */
export function assertVolumePath(value: unknown): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 1024 || value.startsWith('/') || value.endsWith('/') || value.includes('\\') || /[%\x00-\x1f\x7f]/.test(value)) throw new Refusal(400, 'invalid_schema');
  if (value.split('/').some(segment => !segment || segment === '.' || segment === '..')) throw new Refusal(400, 'invalid_schema');
  return value;
}
function safe(value: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value) || value === '.' || value === '..') throw new RangeError('invalid identifier');
  return value;
}
/** New attempt UUID in each PUT: rollback never destroys confirmed metadata bytes. */
export function volumeObjectKey(tenant: string, workspace: string, volume: string, upload: string, attempt: string): string {
  return `datacube/volumes/${[tenant, workspace, volume, upload, attempt].map(safe).join('/')}`;
}
export function uploadPartKey(tenant: string, workspace: string, volume: string, upload: string, part: number, attempt: string): string {
  if (!Number.isInteger(part) || part < 1 || part > maxParts) throw new RangeError('invalid part');
  return `${volumeObjectKey(tenant, workspace, volume, upload, attempt)}/part-${part}`;
}

// The Apps key family can be swept without listing objects from other operations.
export const hostedUploadPrefix='datacube/hosted-volume-uploads/';
const uuid='[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const hostedKey=new RegExp('^'+hostedUploadPrefix+'([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})/([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})/(vol-'+uuid+')/(upl-'+uuid+')/('+uuid+')(?:/part-(?:[1-9]|1[0-6]))?$');
export function hostedUploadKey(tenant:string,workspace:string,volume:string,upload:string,attempt:string,part:number|null){
  const key=hostedUploadPrefix+[tenant,workspace,volume,upload,attempt].map(safe).join('/')+(part===null?'':`/part-${part}`);
  if(!hostedKey.test(key))throw new RangeError('invalid App attempt');
  return key;
}
export function hostedUploadObject(key:string){
  const match=hostedKey.exec(key);
  return match?{key,tenant:match[1]!,workspace:match[2]!,volumeId:match[3]!,uploadId:match[4]!,attempt:match[5]!}:null;
}
