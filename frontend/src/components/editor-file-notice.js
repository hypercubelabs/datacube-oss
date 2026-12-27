// Notice above a file in the editor when the file has a special meaning. Today only the Tess instructions file (as the reference product shows it).
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';

export const INSTRUCTIONS_FILE_NAME = '.assistant_instructions.md';
export const INSTRUCTIONS_LIMIT_TEXT = phrase('Assistant instructions files should only contain up to 20 000 characters.');
export function fileNotice(resource) {
  if (resource?.name !== INSTRUCTIONS_FILE_NAME) return '';
  return `<div class="authoring-access-note authoring-file-notice" role="note"><span>${esc(INSTRUCTIONS_LIMIT_TEXT)}</span><span class="authoring-access-actions"><button type="button" class="text-link" data-a="tcOpenHelp">${phrase`Learn more`}</button></span></div>`;
}
