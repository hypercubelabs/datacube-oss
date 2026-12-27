export const TYPE_API_NAME=/^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
export function suggestTypeApiName(value){
  const words=String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').split(/[^A-Za-z0-9]+/).filter(Boolean);
  return words.map(word=>word.charAt(0).toUpperCase()+word.slice(1)).join('').replace(/^[^A-Za-z]+/,'').slice(0,32);
}
