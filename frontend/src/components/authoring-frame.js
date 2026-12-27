// Shared structure of the official authoring screen. Callers supply state-free markup.
export function authoringFrame({classes='',tabs='',body='',style=''}){return `<div class="authoring-page ${classes}" data-resizer-host ${style?`style="${style}"`:''}>${tabs}<div class="authoring-body">${body}</div></div>`;}
