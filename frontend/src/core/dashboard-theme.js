// Workspace theme (SET-09) on the dashboard canvas: set by a workspace admin in Settings › Appearance; session-info only lets #RRGGBB through.
import {esc} from './utils.js';
import {sessionInfo} from './session-info.js';
export function dashboardThemeAttrs(theme=sessionInfo.defaults().dashboardTheme){
 if(!theme)return '';
 const vars=[['--dash-canvas-bg',theme.canvasBackground],['--dash-widget-bg',theme.widgetBackground],['--dash-widget-border',theme.widgetBorder],['--dash-font',theme.fontColor],['--dash-selection',theme.selection]].filter(([,v])=>v);
 const palette=theme.categoricalColors.length?Array.from({length:20},(_,i)=>[`--chart-${i+1}`,theme.categoricalColors[i%theme.categoricalColors.length]]):[];
 const style=[...vars,...palette].map(([k,v])=>`${k}:${v}`).join(';');
 return ` data-themed="true" data-title-align="${esc(theme.titleAlignment)}"${style?` style="${esc(style)}"`:''}`;
}
