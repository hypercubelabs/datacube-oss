import type { AssetListQuery } from '@datacube/catalog';
export type AssetListHttpQuery = Omit<AssetListQuery, 'limit' | 'favorite' | 'shared' | 'popular'> & { limit?: string; favorite?: 'true' | 'false'; shared?: 'true' | 'false'; popular?: 'true' | 'false' };
export const assetListQuerySchema = { type: 'object', properties: {
  limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 },
  owner: { type: 'string', enum: ['me'] }, tag: { type: 'string', minLength: 1, maxLength: 64 },
  modifiedSince: { type: 'string', minLength: 20, maxLength: 40 }, sort: { type: 'string', enum: ['name', 'modified', 'created', 'relevance'] },
  q: { type: 'string', minLength: 1, maxLength: 512 }, favorite: { type: 'string', enum: ['true', 'false'] }, shared: { type: 'string', enum: ['true', 'false'] },
  popular: { type: 'string', enum: ['true', 'false'] }, parentId: { type: 'string', minLength: 1, maxLength: 128 },
}, additionalProperties: false };
export function assetListRequest(query: AssetListHttpQuery): AssetListQuery {
  const { limit, favorite, shared, popular, ...filters } = query;
  return { ...filters, ...(limit !== undefined ? { limit: Number(limit) } : {}), ...(favorite === 'true' ? { favorite: true } : {}), ...(shared === 'true' ? { shared: true } : {}), ...(popular === 'true' ? { popular: true } : {}) };
}
