// Additive contracts for reading ontology (DAT-59).
import { ref, str, arr, int, obj, nullable } from './common.mjs';

export const ontologyLists = {
  ObjectTypeSummary: obj({ publishedVersion: ref('ObjectTypeVersion'), objectCount: int() }),
  ObjectTypeList: obj({ items: arr(ref('ObjectTypeSummary'), 0, 100), nextCursor: nullable(str(2048)) }),
  ObjectTypeVersionList: obj({ items: arr(ref('ObjectTypeVersion'), 0, 100), nextCursor: nullable(str(2048)) }),
  ObjectTypeDetail: obj({ publishedVersion: ref('ObjectTypeVersion'), objectCount: int(), versions: ref('ObjectTypeVersionList') }),
  ObjectList: obj({ items: arr(ref('ObjectRecord'), 0, 100), nextCursor: nullable(str(2048)) }),
  ObjectRelationList: obj({ items: arr(ref('Relation'), 0, 100), nextCursor: nullable(str(2048)) }),
};
