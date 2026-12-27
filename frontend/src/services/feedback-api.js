// Product feedback through the real API: POST /v1/feedback with an Idempotency-Key (mutate keeps the same key while the same text is retried).
// The server takes the person and workspace from the session; the body carries the page, the text, mayContact and, when the person captured one, a PNG data URL (up to 2 MiB decoded).
import {phrase} from '../core/i18n.js';
import {mutate} from '../real/api.js';

export const FEEDBACK_MAX = 10000;
// Current screen as an absolute local route, without query or hash ('#/workspace?folder=1' becomes '/workspace').
export const currentPage = () => {
  const route = location.hash.replace(/^#/, '').split(/[?#]/)[0].replace(/\/+$/, '');
  return route.startsWith('/') && route.length > 1 ? route.slice(0, 200) : '/home';
};
// Good / Bad suggestion of the Home: one feedback of the page /home with the item and a rating (Good = 5, Bad = 1).
export const suggestionBody = (item, value) => ({page: '/home', text: phrase`${value} suggestion: ${item.type} "${item.name}" (${item.resourceKind || phrase('item')} ${item.id})`.slice(0, FEEDBACK_MAX), rating: value === 'Good' ? 5 : 1});
export const feedbackApi = {
  async suggestion(item, value) {
    if (!['Good', 'Bad'].includes(value)) throw new Error(phrase('Choose Good or Bad feedback.'));
    const done = await mutate('/v1/feedback', suggestionBody(item, value));
    if (!done.body?.id && done.status !== 201) throw new Error(phrase('The server did not confirm the feedback.'));
    return done.body;
  },
  async send(text, {screenshot = null, mayContact = false} = {}) {
    const body = String(text ?? '').trim();
    if (!body) throw new Error(phrase('Type your feedback first.'));
    if (body.length > FEEDBACK_MAX) throw new Error(phrase`Feedback can have up to ${FEEDBACK_MAX} characters.`);
    const done = await mutate('/v1/feedback', {page: currentPage(), text: body, mayContact: !!mayContact, ...(screenshot ? {screenshot} : {})});
    if (!done.body?.id && done.status !== 201) throw new Error(phrase('The server did not confirm the feedback.'));
    return done.body;
  },
};

export const SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;
const decodedBytes = url => Math.floor((url.length - url.indexOf(',') - 1) * 3 / 4);
// "Capture a screenshot": asks the browser for one frame of the screen the person chooses (getDisplayMedia), draws it as a PNG and,
// when it is over 2 MiB, shrinks it until it fits. Rejects with the browser's refusal so the panel can say why.
export async function captureScreenshot() {
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error(phrase('This browser cannot capture the screen.'));
  let stream;
  try { stream = await navigator.mediaDevices.getDisplayMedia({video: true, audio: false}); }
  catch (error) { throw new Error(error?.name === 'NotAllowedError' ? phrase('The browser did not allow the screen capture.') : phrase`The screen capture could not start: ${error?.message || error?.name || phrase('unknown error')}`); }
  try {
    const video = document.createElement('video');
    video.muted = true; video.srcObject = stream;
    await new Promise((resolve, reject) => { video.onloadedmetadata = resolve; video.onerror = () => reject(new Error(phrase('The captured screen could not be read.'))); });
    await video.play();
    await new Promise(resolve => video.requestVideoFrameCallback ? video.requestVideoFrameCallback(() => resolve()) : setTimeout(resolve, 200));
    const width = video.videoWidth, height = video.videoHeight;
    if (!width || !height) throw new Error(phrase('The captured screen is empty.'));
    let scale = 1, url = '';
    for (let n = 0; n < 8; n++) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      url = canvas.toDataURL('image/png');
      if (url.startsWith('data:image/png') && decodedBytes(url) <= SCREENSHOT_MAX_BYTES) return url;
      scale *= 0.7;
    }
    throw new Error(phrase('The screenshot is larger than 2 MiB even after reducing it.'));
  } finally { stream.getTracks().forEach(track => track.stop()); }
}
