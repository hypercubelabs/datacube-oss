// Only for HTML from trusted renderers. Bind controls to the owning dispatcher
// and leave unsupported controls visible without making them actionable.
export function scopeControls(html,{buttons,inputs,href,scope,buttonAllowed=()=>true}){
 return html.replace(/<button\b[^>]*>/g,tag=>{
  const action=tag.match(/data-a="([^"]+)"/)?.[1];
  return buttons.has(action)&&buttonAllowed(action,tag)?tag:tag.replace(/\sdisabled\b/g,'').replace(/>$/,' disabled>');
 }).replace(/<(input|select|textarea)\b[^>]*>/g,tag=>inputs.has(tag.match(/data-in="([^"]+)"/)?.[1])?tag:tag.replace(/\sdisabled\b/g,'').replace(/>$/,' disabled>'))
  .replace(/<a\b[^>]*>/g,tag=>href(tag.match(/href="([^"]*)"/)?.[1]||'')?tag:tag.replace(/\s(?:href|target|rel)="[^"]*"/g,'').replace(/>$/,' role="link" aria-disabled="true" tabindex="-1">'))
  .replace(/data-a=/g,`data-${scope}-a=`).replace(/data-in=/g,`data-${scope}-in=`);
}
