// The "Cluster size" of the reference SQL warehouse form, expressed in what a Datacube compute pool really has: the memory
// of one run. The table (2X-Small to 5X-Large) is the server's: GET /v1/engines/{id}/sizes says which sizes this engine and
// this installation accept and, for the others, which limit stops them. CPU time and timeout of a run keep the installation
// defaults and are only sent when the size changes.
import {t} from '../core/i18n.js';

const MiB = 1048576;
export const DEFAULT_CPU_MILLIS = 60000, DEFAULT_TIMEOUT_SECONDS = 120, DEFAULT_QUEUE = 10;
const NAMES = ['2X-Small', 'X-Small', 'Small', 'Medium', 'Large', 'X-Large', '2X-Large', '3X-Large', '4X-Large', '5X-Large'];
// Same memory per size as the server table (256 MiB, doubling at each step). Whether a size is accepted is only known from the server.
export const WAREHOUSE_SIZES = Object.freeze(NAMES.map((value, index) => Object.freeze({value, label: value, memoryBytes: 256 * MiB * 2 ** index})));
export const memoryText = bytes => {
  if (!Number.isFinite(bytes)) return '—';
  const mib = bytes / MiB;
  return mib >= 1024 ? `${Number.isInteger(mib / 1024) ? mib / 1024 : (mib / 1024).toFixed(1)} GiB` : `${Number.isInteger(mib) ? mib : mib.toFixed(1)} MiB`;
};
// Why the server does not accept a size: the engine's limit for one run, or the memory of the installation.
export const sizeLimitText = limit => limit === 'engine' ? t('compute.size.limitEngine') : limit === 'installation' ? t('compute.size.limitInstallation') : '';
// The options of the size list from a ComputeSizePage. Without a page (not read) every size is offered and the server decides on save.
export function sizeOptions(page) {
  const items = Array.isArray(page?.items) ? page.items : null;
  return WAREHOUSE_SIZES.map(size => {
    if (!items) return {...size, available: true, limit: null};
    const item = items.find(entry => entry?.name === size.value);
    return {...size, memoryBytes: Number.isFinite(item?.memoryBytes) ? item.memoryBytes : size.memoryBytes, available: item?.available === true, limit: item ? item.limit ?? null : 'installation'};
  });
}
export const sizeOfProfile = profile => WAREHOUSE_SIZES.find(item => item.memoryBytes === profile?.memoryBytes)?.value || null;
// options: the sizeOptions of the engine, when the server's table was read; a size it does not accept is refused here, with its reason.
export const profileForSize = (size, base, options) => {
  const item = (options || WAREHOUSE_SIZES).find(entry => entry.value === size);
  if (!item) throw new Error(t('compute.size.unknown'));
  if (options && item.available === false) throw new Error(sizeLimitText(item.limit) || t('compute.size.unknown'));
  return {memoryBytes: item.memoryBytes, cpuMillis: base?.cpuMillis ?? DEFAULT_CPU_MILLIS, timeoutSeconds: base?.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS};
};
