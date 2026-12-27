// SHL-10: Share identifier (OpenSharing ID) shown in the avatar menu. It comes from the server (GET /v1/open-sharing/context), is
// the same as the recipient uses to point to this installation; it is never invented in the client.
import {request} from '../real/api.js';

let id = '', state = 'idle', inflight = null;
const valid = body => body && typeof body.sharingIdentifier === 'string' && body.sharingIdentifier.length > 0 && body.sharingIdentifier.length <= 128;

export const sharingId = {
  value: () => id,
  loading: () => state === 'loading',
  /** Read once per session; fail let "not available" and try again at the next opening of the menu. */
  async ensure() {
    if (id) return id;
    if (inflight) return inflight;
    state = 'loading';
    inflight = request('/v1/open-sharing/context').then(result => { if (valid(result.body)) id = result.body.sharingIdentifier; }, () => {}).then(() => { state = id ? 'ready' : 'failed'; inflight = null; return id; });
    return inflight;
  },
  reset() { id = ''; state = 'idle'; inflight = null; },
};
