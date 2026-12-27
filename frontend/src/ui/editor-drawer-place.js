// Places the right-hand editor panels (comments, version history) the way the reference product does:
// - comments: inside the editor area, below the toolbar and above "Add parameter" / Output;
// - version history: full height from the top of the tab strip, against the right icon rail.
// The page is laid out by CSS; this only reads the live positions after each render and when the page resizes.
const watched = new WeakSet();
let observer = null;

export function placeEditorDrawer() {
  const drawer = document.querySelector('.editor-drawer');
  if (!drawer) return;
  const clear = () => ['top', 'bottom', 'right'].forEach(name => drawer.style.removeProperty(name));
  const rail = document.querySelector('.editor-right-rail'), page = document.querySelector('.authoring-page');
  if (!rail || !page || innerWidth <= 700 || !rail.getClientRects().length) { clear(); return; }
  const rail_ = rail.getBoundingClientRect(), page_ = page.getBoundingClientRect();
  const set = (name, px) => drawer.style.setProperty(name, Math.round(px) + 'px');
  set('right', innerWidth - rail_.left);
  if (drawer.classList.contains('versions-drawer')) {
    set('top', (document.querySelector('.authoring-tabs') || page).getBoundingClientRect().top);
    set('bottom', innerHeight - page_.bottom);
  } else {
    const pane = document.querySelector('.authoring-pane.focused-pane') || document.querySelector('.authoring-pane');
    const toolbar = pane?.querySelector('.authoring-toolbar'), below = pane?.querySelector('.authoring-parameters, .authoring-output');
    set('top', (toolbar || pane || page).getBoundingClientRect()[toolbar ? 'bottom' : 'top']);
    set('bottom', innerHeight - (below ? below.getBoundingClientRect().top : page_.bottom));
  }
  if (!observer && typeof ResizeObserver === 'function') observer = new ResizeObserver(() => placeEditorDrawer());
  for (const element of [page, document.querySelector('.authoring-panes'), document.querySelector('.authoring-output')]) if (element && observer && !watched.has(element)) { watched.add(element); observer.observe(element); }
}
window.addEventListener('resize', () => placeEditorDrawer());
