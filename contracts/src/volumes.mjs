// DAT-75: file storage contract by schema. Physical keys never leave the API.
import { arr, digest, id, int, nullable, obj, ref, resource, str, time } from './common.mjs';

export const volumes = {
  // DAT-264 (CAT-26): volumeType and storageLocation; the external volume is on a s3:// path below an external location (CAT-01).
  Volume: resource({ catalog: id, schema: id, name: {type:'string',pattern:'^[a-z0-9][a-z0-9_]{0,62}$'}, comment: nullable(str(1000)), ownerSubjectId: id, revision: int(1), createdAt: time, updatedAt: time, volumeType: { type: 'string', enum: ['MANAGED', 'EXTERNAL'] }, storageLocation: nullable(str(1072)) }, ['volumeType', 'storageLocation']),
  VolumeRequest: obj({ name: {type:'string',pattern:'^[a-z0-9][a-z0-9_]{0,62}$'}, comment: nullable(str(1000)), volumeType: { type: 'string', enum: ['MANAGED', 'EXTERNAL'] }, storageLocation: str(1072) }, ['comment', 'volumeType', 'storageLocation']),
  // DAT-248 (CAT-23, CAT-25): Rename and Change owner of the volume; at least one of the two. Owner by id (solved between person, service and group) or {kind,id}.
  VolumeUpdateRequest: { ...obj({ name: {type:'string',pattern:'^[a-z0-9][a-z0-9_]{0,62}$'}, owner: { oneOf: [id, obj({ kind: { type: 'string', enum: ['human', 'service', 'group'] }, id })] } }, ['name', 'owner']), minProperties: 1 },
  VolumePage: obj({ items: arr(ref('Volume'), 0, 200), nextCursor: nullable(str(2048)) }),
  VolumeEntry: obj({ path: str(1024), kind: { type: 'string', enum: ['file', 'directory'] }, sizeBytes: nullable(int(0)), contentType: nullable({type:'string',minLength:1,maxLength:255,pattern:'^[ -~]+$'}), updatedAt: time, digest }, ['digest']),
  VolumeEntryPage: obj({ items: arr(ref('VolumeEntry'), 0, 1000), nextCursor: nullable(str(2048)) }),
  DirectoryRequest: obj({ path: str(1024) }),
  UploadRequest: obj({ path: str(1024), sizeBytes: int(0, 16777216), contentType: nullable({type:'string',minLength:1,maxLength:255,pattern:'^[ -~]+$'}) }, ['contentType']),
  UploadPart: obj({ partNumber: int(1, 16), sha256: {type:'string',pattern:'^[a-f0-9]{64}$'} }),
  UploadCompleteRequest: obj({ parts: arr(ref('UploadPart'), 1, 16) }),
  VolumeUpload: resource({ volumeId: id, path: str(1024), sizeBytes: int(0, 16777216), contentType: nullable({type:'string',minLength:1,maxLength:255,pattern:'^[ -~]+$'}), revision: int(1), state: { type: 'string', enum: ['open', 'completed', 'aborted', 'expired'] }, expiresAt: time, createdAt: time }),
};
