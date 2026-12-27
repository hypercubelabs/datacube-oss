// Minimal INI syntax modeled on ~/.databrickscfg, with `[profile]` sections, `key = value` entries and comments starting with # or ;.
export type IniSections = Map<string, Record<string, string>>;

export function parseIni(text: string): IniSections {
  const sections: IniSections = new Map();
  let current: Record<string, string> | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const head = /^\[(.+)\]$/.exec(line);
    if (head) {
      const name = head[1]!.trim();
      current = sections.get(name) ?? {};
      sections.set(name, current);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0 || !current) continue;
    current[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return sections;
}

/** Update (or create) a section preserving the other lines, comments included. */
export function upsertIniSection(text: string, section: string, values: Record<string, string>): string {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text === '' ? [] : text.split(/\r?\n/);
  const pending = { ...values };
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const head = /^\s*\[(.+)\]\s*$/.exec(lines[i]!);
    if (!head) continue;
    if (start >= 0) { end = i; break; }
    if (head[1]!.trim() === section) start = i;
  }
  if (start < 0) {
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (lines.length) lines.push('');
    lines.push(`[${section}]`);
    for (const [k, v] of Object.entries(pending)) lines.push(`${k} = ${v}`);
    return lines.join(nl) + nl;
  }
  for (let i = start + 1; i < end; i++) {
    const eq = lines[i]!.indexOf('=');
    const key = eq > 0 && !/^\s*[#;]/.test(lines[i]!) ? lines[i]!.slice(0, eq).trim() : '';
    if (key && key in pending) {
      lines[i] = `${key} = ${pending[key]}`;
      delete pending[key];
    }
  }
  let insertAt = end;
  while (insertAt > start + 1 && lines[insertAt - 1] === '') insertAt--;
  lines.splice(insertAt, 0, ...Object.entries(pending).map(([k, v]) => `${k} = ${v}`));
  const joined = lines.join(nl);
  return joined.endsWith(nl) ? joined : joined + nl;
}
