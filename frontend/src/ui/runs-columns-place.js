// The column menu is shared by Runs and the Job Runs tab.
// Viewport coordinates avoid header and scroll table clippings.
import {focus, focusKey} from '../core/utils.js';

const OPENER = 'button[data-a="runsColumnsMenu"], button[data-a="jobDetailRunsColumnsMenu"]';

export function placeRunColumnsMenu() {
  const menu = document.querySelector('.runs-columns-menu');
  const opener = menu?.closest('th')?.querySelector(OPENER);
  if (!menu || !opener || !opener.getClientRects().length) return;
  const rect = opener.getBoundingClientRect(), margin = 8, gap = 4;
  const width = Math.min(200, Math.max(0, innerWidth - margin * 2));
  const wanted = Math.min(menu.scrollHeight + 2, Math.max(0, innerHeight - margin * 2));
  const below = Math.max(0, innerHeight - rect.bottom - margin - gap);
  const above = Math.max(0, rect.top - margin - gap);
  const down = below >= wanted || below >= above;
  const height = Math.min(wanted, down ? below : above);
  const top = down ? rect.bottom + gap : rect.top - height - gap;
  menu.style.left = Math.max(margin, Math.min(rect.right - width, innerWidth - width - margin)) + 'px';
  menu.style.top = Math.max(margin, Math.min(top, innerHeight - height - margin)) + 'px';
  menu.style.maxHeight = height + 'px';
}

function closeColumnsMenu(returnFocus = false) {
  const opener = document.querySelector('.runs-columns-menu')?.closest('th')?.querySelector(OPENER);
  if (!opener) return;
  const key = focusKey(opener);
  opener.click();
  if (returnFocus) focus(key);
}

window.addEventListener('resize', placeRunColumnsMenu);
// Scrolling the list of options does not change the menu position.
document.addEventListener?.('scroll', event => {
  if (!event.target.closest?.('.runs-columns-menu')) placeRunColumnsMenu();
}, true);
document.addEventListener?.('keydown', event => {
  if (event.key === 'Escape' && document.querySelector('.runs-columns-menu')) {
    event.preventDefault(); closeColumnsMenu(true);
  }
});
document.addEventListener?.('pointerdown', event => {
  const menu = document.querySelector('.runs-columns-menu');
  const opener = menu?.closest('th')?.querySelector(OPENER);
  if (menu && !menu.contains(event.target) && !opener?.contains(event.target)) closeColumnsMenu();
});
