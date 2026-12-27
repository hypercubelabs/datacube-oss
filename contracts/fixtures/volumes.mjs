export function volumeFixtures(e, reject) {
  const now = '2026-10-23T12:00:00Z';
  e.VolumeRequest = { name: 'landing', comment: null };
  e.VolumeUpdateRequest = { name: 'landing_raw', owner: { kind: 'group', id: 'data-engineers' } };
  e.Volume = { ref: { tenantId: 'tenant-fixture', workspaceId: 'workspace-fixture', kind: 'volume', id: 'volume-1', version: 'current' }, catalog: 'main', schema: 'analytics', name: 'landing', comment: null, ownerSubjectId: 'ana', revision: 1, createdAt: now, updatedAt: now };
  e.VolumePage = { items: [e.Volume], nextCursor: null };
  e.VolumeEntry = { path: 'dados/arquivo.csv', kind: 'file', sizeBytes: 12, contentType: 'text/csv', updatedAt: now };
  e.VolumeEntryPage = { items: [e.VolumeEntry], nextCursor: null };
  e.DirectoryRequest = { path: 'dados' };
  e.UploadRequest = { path: 'dados/arquivo.csv', sizeBytes: 12, contentType: 'text/csv' };
  e.UploadPart = { partNumber: 1, sha256: 'a'.repeat(64) };
  e.UploadCompleteRequest = { parts: [e.UploadPart] };
  e.VolumeUpload = { ref: { ...e.Volume.ref, id: 'upload-1' }, volumeId: 'volume-1', path: 'dados/arquivo.csv', sizeBytes: 12, contentType: 'text/csv', revision: 1, state: 'open', expiresAt: now, createdAt: now };
  reject('VolumeUpdateRequest', 'VolumeUpdateRequest: recusa corpo vazio', v => { delete v.name; delete v.owner; });
  reject('VolumeUpdateRequest', 'VolumeUpdateRequest: recusa nome com maiúscula', v => { v.name = 'Landing'; });
  for (const schema of ['VolumeUpdateRequest','VolumePage','VolumeEntryPage','VolumeRequest','Volume','VolumeEntry','DirectoryRequest','UploadRequest','UploadPart','UploadCompleteRequest','VolumeUpload']) reject(schema, `${schema}: recusa campo desconhecido`, v => v.intruso = true);
}
