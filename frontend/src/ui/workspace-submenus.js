// Keep the branch open while the pointer travels from the parent menu to its options.
export function placeWorkspaceSubmenus(menu, overlay) {
  if (!menu.classList.contains('ws-menu')) return;
  const triggers = [...menu.querySelectorAll('[data-ws-submenu]:not(:disabled)')];
  if (!triggers.length) return;
  const panelOf = trigger => trigger.nextElementSibling;
  const active = () => triggers.find(trigger => trigger.getAttribute('aria-expanded') === 'true');

  function position(trigger) {
    const panel = panelOf(trigger);
    const row = trigger.getBoundingClientRect();
    panel.classList.remove('ws-submenu-inline');
    const width = panel.offsetWidth;
    const preferRight = trigger.parentElement.classList.contains('ws-sub-right');
    const roomRight = row.right + width <= innerWidth - 8;
    const roomLeft = row.left - width >= 8;
    if (!roomRight && !roomLeft) {
      panel.classList.add('ws-submenu-inline');
      menu.style.top = `${Math.min(menu.offsetTop, Math.max(8, innerHeight - menu.offsetHeight - 8))}px`;
      return;
    }
    const left = (preferRight && roomRight) || !roomLeft ? row.right : row.left - width;
    panel.style.left = `${left}px`;
    panel.style.top = `${Math.max(8, Math.min(row.top, innerHeight - panel.offsetHeight - 8))}px`;
  }

  function open(trigger, focus = false) {
    const previous = active();
    if (previous && previous !== trigger) previous.setAttribute('aria-expanded', 'false');
    overlay.workspaceSubmenu = trigger?.dataset.wsSubmenu ?? null;
    if (!trigger) return;
    trigger.setAttribute('aria-expanded', 'true');
    position(trigger);
    if (focus) panelOf(trigger).querySelector('[role="menuitem"]:not(:disabled)')?.focus();
  }

  const restored = triggers.find(trigger => trigger.dataset.wsSubmenu === overlay.workspaceSubmenu);
  if (restored) open(restored);
  if (menu.dataset.wsSubmenusBound) return;
  menu.dataset.wsSubmenusBound = 'true';

  let pending;
  for (const trigger of triggers) {
    trigger.addEventListener('pointerenter', event => {
      if (event.pointerType === 'touch') return;
      clearTimeout(pending);
      // Crossing another trigger on the way to a submenu must not switch the branch.
      if (!active()) open(trigger);
      else pending = setTimeout(() => { if (menu.isConnected) open(trigger); }, 240);
    });
    trigger.addEventListener('pointerleave', () => clearTimeout(pending));
    trigger.addEventListener('click', () => {
      clearTimeout(pending);
      open(trigger, true);
    });
  }

  menu.addEventListener('keydown', event => {
    const trigger = event.target.closest('[data-ws-submenu]:not(:disabled)');
    const previous = active();
    const inBranch = previous && panelOf(previous).contains(event.target);
    if (event.key === 'ArrowRight' && trigger) {
      clearTimeout(pending);
      event.preventDefault();
      open(trigger, true);
    } else if (previous && (event.key === 'Escape' || event.key === 'ArrowLeft' && inBranch)) {
      clearTimeout(pending);
      event.preventDefault();
      event.stopPropagation();
      open(null);
      previous.focus();
    }
  });
}
