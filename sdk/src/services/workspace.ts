import {sdkText} from '../strings.ts';
import type { NotebookCell, NotebookDocument, SavedQuery, TrashItem, WorkspaceEntry, WorkspaceTree } from '../generated/types.ts';
import { ConfigError } from '../errors.ts';
import type { ListOptions } from '../pagination.ts';
import { Service, seg } from './base.ts';

export type ExportedItem = { kind: 'notebook'; document: NotebookDocument } | { kind: 'query'; document: SavedQuery };

/** Split `/a/b/c` into names; `/` and empty are the root. */
export function splitWorkspacePath(path: string): string[] {
  const names = path.split('/').filter(Boolean);
  if (names.some(n => n === '.' || n === '..')) throw new ConfigError(`${sdkText.invalidPath}${path}${sdkText.noOr}`);
  return names;
}

/** `w.workspace`: Workspace tree by path. The path is solved in the client, going down the folders (GET /v1/workspace and GET /v1/folders/{id}/items). */
export class WorkspaceService extends Service {
  async tree(): Promise<WorkspaceTree> {
    return (await this.client.request<WorkspaceTree>({ method: 'GET', path: '/v1/workspace' })).data;
  }

  listFolder(folderId: string, options?: ListOptions): AsyncGenerator<WorkspaceEntry, void, undefined> {
    return this.paged<WorkspaceEntry>(`/v1/folders/${seg(folderId)}/items`, options);
  }

  /** Finds the path entry (name by name, from the root). Unexistent: clear error. */
  async resolve(path: string): Promise<WorkspaceEntry> {
    let current = (await this.tree()).root;
    let walked = '';
    for (const name of splitWorkspacePath(path)) {
      if (current.kind !== 'folder') throw new ConfigError(`"${walked || '/'}${sdkText.isNotAFolder}`);
      let found: WorkspaceEntry | undefined;
      for await (const item of this.listFolder(current.ref.id)) if (item.name === name) { found = item; break; }
      if (!found) throw new ConfigError(`${sdkText.pathNotFound}${walked}/${name}`);
      current = found;
      walked += `/${name}`;
    }
    return current;
  }

  /** Lists a folder (or returns the entry itself if the path is not folder). */
  async list(path: string, options?: ListOptions): Promise<WorkspaceEntry[]> {
    const entry = await this.resolve(path);
    if (entry.kind !== 'folder') return [entry];
    const out: WorkspaceEntry[] = [];
    for await (const item of this.listFolder(entry.ref.id, options)) out.push(item);
    return out;
  }

  getStatus(path: string): Promise<WorkspaceEntry> {
    return this.resolve(path);
  }

  /** Creates the folder and missing ones on the path (`mkdir -p`). Returns the final folder. */
  async mkdirs(path: string): Promise<WorkspaceEntry> {
    let current = (await this.tree()).root;
    for (const name of splitWorkspacePath(path)) {
      let found: WorkspaceEntry | undefined;
      for await (const item of this.listFolder(current.ref.id)) if (item.name === name) { found = item; break; }
      if (found && found.kind !== 'folder') throw new ConfigError(`"${found.path}${sdkText.alreadyExistsAndIsNotAFolder}`);
      current = found ?? (await this.client.request<WorkspaceEntry>({ method: 'POST', path: '/v1/folders', body: { parent: current.ref, name } })).data;
    }
    return current;
  }

  /** Sends it to the person's trash (see, notebook, app or folder); back by `w.trash.restore`. */
  async delete(path: string, options: { etag?: string | undefined } = {}): Promise<WorkspaceEntry> {
    const entry = await this.resolve(path);
    const etag = options.etag ?? `"${entry.revision}"`;
    return (await this.client.request<WorkspaceEntry>({ method: 'POST', path: `/v1/assets/${seg(entry.ref.id)}/trash`, etag })).data;
  }

  /** Exports a notebook (GET /v1/notebooks/{id}) or a query (GET /v1/queries/{id}). */
  async export(path: string): Promise<ExportedItem> {
    const entry = await this.resolve(path);
    if (entry.kind === 'notebook') return { kind: 'notebook', document: (await this.client.request<NotebookDocument>({ method: 'GET', path: `/v1/notebooks/${seg(entry.ref.id)}` })).data };
    if (entry.kind === 'query') return { kind: 'query', document: (await this.client.request<SavedQuery>({ method: 'GET', path: `/v1/queries/${seg(entry.ref.id)}` })).data };
    throw new ConfigError(`${sdkText.onlyNotebooksAndQueriesCanBeExported}${path}${sdkText.is}${entry.kind})`);
  }

  /** Creates (or, with `overwrite`, rewrote) a notebook on the way. The destination folder needs to exist. */
  async importNotebook(path: string, input: { language: 'python' | 'sql'; cells: NotebookCell[]; overwrite?: boolean | undefined }): Promise<NotebookDocument> {
    const names = splitWorkspacePath(path);
    const name = names.pop();
    if (!name) throw new ConfigError(sdkText.provideANotebookPathEGUsers);
    const parent = await this.resolve(`/${names.join('/')}`);
    let existing: WorkspaceEntry | undefined;
    for await (const item of this.listFolder(parent.ref.id)) if (item.name === name) { existing = item; break; }
    if (existing) {
      if (!input.overwrite) throw new ConfigError(`${path}${sdkText.alreadyExistsUseOverwrite}`);
      if (existing.kind !== 'notebook') throw new ConfigError(`${path}${sdkText.existsAndIsNotANotebook}`);
      const p = `/v1/notebooks/${seg(existing.ref.id)}`;
      const etag = await this.client.readEtag(p);
      return (await this.client.request<NotebookDocument>({ method: 'PUT', path: p, body: { cells: input.cells, language: input.language }, etag })).data;
    }
    return (await this.client.request<NotebookDocument>({ method: 'POST', path: '/v1/notebooks', body: { name, parentId: parent.ref.id, language: input.language, cells: input.cells } })).data;
  }
}

/** `w.trash`: the person's own trash. */
export class TrashService extends Service {
  list(options?: ListOptions): AsyncGenerator<TrashItem, void, undefined> {
    return this.paged<TrashItem>('/v1/trash', options);
  }

  async restore(id: string, options: { etag?: string | undefined } = {}): Promise<WorkspaceEntry> {
    return (await this.client.request<WorkspaceEntry>({ method: 'POST', path: `/v1/trash/${seg(id)}/restore`, ...(options.etag ? { etag: options.etag } : {}) })).data;
  }

  /** Definitive deletion of a trash item. */
  async delete(id: string): Promise<void> {
    await this.client.request({ method: 'DELETE', path: `/v1/trash/${seg(id)}` });
  }

  /** Empty the whole dumpster. */
  async empty(): Promise<void> {
    await this.client.request({ method: 'DELETE', path: '/v1/trash' });
  }
}
