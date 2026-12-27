// Tess chat preferences that follow the person (GET/PUT /v1/preferences): how the panel opens and the default approval mode.
// They are read from the preferences loaded at login; nothing about them lives in this browser.
import {userPreferences} from '../core/theme.js';
import {preferencesApi} from './preferences-api.js';

// "Docked" is the floating card over the content, "Side" the panel in its own column (the reference product).
export const panelView = () => userPreferences()?.tessPanelView === 'docked' ? 'docked' : 'side';
// Auto-approve is the default, as in the reference product. Actions still wait for a person's Approve in Actions.
export const approvalDefault = () => userPreferences()?.tessApprovalMode === 'ask' ? 'ask' : 'auto';
// Saves one choice. The screen already shows it (preferencesApi.save applies it at once and undoes it if the server refuses).
export async function saveTessPreference(patch) {
  const current = userPreferences()?.etag ? userPreferences() : await preferencesApi.get();
  return preferencesApi.save(current, patch);
}
