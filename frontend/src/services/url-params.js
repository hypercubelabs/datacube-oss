// Address with changed parameters (pure, for testing): empty, null or undefined value takes the parameter.
export function withParams(hash, changes) {
  const [path = '', query = ''] = String(hash || '').replace(/^#\/?/, '').split('?');
  const params = new URLSearchParams(query);
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined || value === null || value === '') params.delete(key);
    else params.set(key, String(value));
  }
  const text = params.toString();
  return '#/' + path + (text ? '?' + text : '');
}
