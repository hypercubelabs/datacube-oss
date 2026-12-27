// Git objects in memory (DAT-248, WSP-01): blob, tree and commit in Git's own format, with the hash SHA-1 that Git calculates.
// There is no Git disk or binary repository: nothing from the cloned repository runs (hooks, filters, attributes) and no path
// turns to local file. Input names are checked here; a name that Git refuses (".git", "..", bar, NUL) rejects the entire repository.
import { createHash } from 'node:crypto';

export type GitObjectType = 'blob' | 'tree' | 'commit' | 'tag';
export const ZERO_SHA = '0'.repeat(40);
export const SHA = /^[0-9a-f]{40}$/;
export const FILE_MODE = '100644', TREE_MODE = '40000';

export class GitFormatError extends Error {
  readonly reason: string;
  constructor(reason: string) { super(reason); this.name = 'GitFormatError'; this.reason = reason; }
}

export const objectId = (type: GitObjectType, body: Uint8Array): string => createHash('sha1').update(`${type} ${body.length}\0`).update(body).digest('hex');

export interface TreeEntry { mode: string; name: string; sha: string }

/** Name of a tree entry that can become a workspace item without leaving the folder: the same rules as Git applies in fsck and checkout. */
export function safeEntryName(name: string): boolean {
  if (!name || name.length > 255 || name === '.' || name === '..') return false;
  if (/[\/\\\u0000-\u001f\u007f]/u.test(name)) return false;
  // ".git" in any box and the nicknames of NTFS/HFS (".git.", "git~1") would open the internal repository in a common checkout.
  const folded = name.toLowerCase().replace(/[‌-‏‪-‮⁪-⁯﻿]/gu, '').replace(/[. ]+$/, '');
  return folded !== '.git' && folded !== 'git~1';
}

const isTree = (mode: string) => mode === TREE_MODE || mode === '040000';

export function parseTree(body: Buffer): TreeEntry[] {
  const entries: TreeEntry[] = [];
  let pos = 0;
  while (pos < body.length) {
    const space = body.indexOf(0x20, pos), nul = space < 0 ? -1 : body.indexOf(0, space);
    if (space < 0 || nul < 0 || nul + 21 > body.length) throw new GitFormatError('tree');
    const mode = body.subarray(pos, space).toString('latin1'), name = body.subarray(space + 1, nul).toString('utf8');
    if (!/^[0-7]{5,6}$/.test(mode)) throw new GitFormatError('tree-mode');
    if (!safeEntryName(name) || Buffer.byteLength(name) !== nul - space - 1) throw new GitFormatError('tree-name');
    entries.push({ mode, name, sha: body.subarray(nul + 1, nul + 21).toString('hex') });
    pos = nul + 21;
  }
  return entries;
}

/** Git order: bytes of name, with the folder compared as "name/". */
export function encodeTree(entries: TreeEntry[]): Buffer {
  const key = (e: TreeEntry) => Buffer.from(isTree(e.mode) ? `${e.name}/` : e.name, 'utf8');
  const sorted = [...entries].sort((a, b) => Buffer.compare(key(a), key(b)));
  return Buffer.concat(sorted.map(e => Buffer.concat([Buffer.from(`${e.mode} ${e.name}\0`, 'utf8'), Buffer.from(e.sha, 'hex')])));
}

export interface Commit { tree: string; parents: string[]; author: string; committer: string; message: string }

export function parseCommit(body: Buffer): Commit {
  const text = body.toString('utf8'), split = text.indexOf('\n\n');
  const head = split < 0 ? text : text.slice(0, split), message = split < 0 ? '' : text.slice(split + 2);
  let tree = '', author = '', committer = '';
  const parents: string[] = [];
  for (const line of head.split('\n')) {
    if (line.startsWith('tree ')) tree = line.slice(5);
    else if (line.startsWith('parent ')) parents.push(line.slice(7));
    else if (line.startsWith('author ')) author = line.slice(7);
    else if (line.startsWith('committer ')) committer = line.slice(10);
  }
  if (!SHA.test(tree) || parents.some(p => !SHA.test(p))) throw new GitFormatError('commit');
  return { tree, parents, author, committer, message };
}

export function encodeCommit(c: Commit): Buffer {
  return Buffer.from([`tree ${c.tree}`, ...c.parents.map(p => `parent ${p}`), `author ${c.author}`, `committer ${c.committer}`, '', c.message.endsWith('\n') ? c.message : `${c.message}\n`].join('\n'), 'utf8');
}

/** "Name <email> 1730000000 +0000". Name and email without "<", ">" or line break (git uses them as delimiters). */
export function signature(name: string, email: string, when: Date): string {
  const clean = (s: string) => s.replace(/[<>\n\r\u0000]/g, '').trim();
  return `${clean(name) || 'Datacube'} <${clean(email)}> ${Math.floor(when.getTime() / 1000)} +0000`;
}

/** Name, e-mail and date of a Git; null signature when not following the format. */
export function parseSignature(value: string): { name: string; email: string; at: Date } | null {
  const m = /^(.*?) <([^<>]*)> (\d{1,12}) ([+-]\d{4})$/.exec(value);
  return m ? { name: m[1]!, email: m[2]!, at: new Date(Number(m[3]) * 1000) } : null;
}
