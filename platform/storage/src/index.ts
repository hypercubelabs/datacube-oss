// Data group storage (DAT-33, A05): S3 gateway for SeaweedFS (saging by run/attempt with verified checksum),
// Polaris snapshot publisher (REST Iceberg), temporary reading credentials via STS attached to the table and read
// per page with the policy revalidated each page. Python side (PyIceberg/PyArrow) is in adapters/engines/iceberg-publisher.
export { PolarisSnapshotPublisher } from './publisher.ts';
export type { PolarisPublisherOptions } from './publisher.ts';
export { PolarisClient, PolarisError, icebergInteger, parseIcebergJson, tableOf } from './iceberg.ts';
export type { CommitOutcome, IcebergSnapshot, LoadedTable, PolarisCredential, PolarisOptions, RestObject } from './iceberg.ts';
export { DescriptorError, parseDescriptor, verifyDescriptor } from './descriptor.ts';
export type { DescriptorExpectation, StageContent, StageDescriptor, StagedFile, StagedSnapshot } from './descriptor.ts';
export { attemptPaths, expectedTableKey, icebergSnapshotId, keyOfLocation, maxIcebergSnapshotId, resultKey, safe, stagingPrefix, summaryKeys, tableIdentifier, tableKeyOf, warehousePrefix } from './naming.ts';
export type { AttemptPaths, TableIdentifier } from './naming.ts';
export { S3Client, S3Error, xmlTag } from './s3.ts';
export type { ListedObject, ObjectHead, PutOptions, PutResult, S3ClientOptions } from './s3.ts';
export { assumeRole, StsError } from './sts.ts';
export type { AssumeRoleOptions, TemporaryCredentials } from './sts.ts';
export { encodeRfc3986, sha256Hex, signRequest } from './sigv4.ts';
export type { AwsCredentials, SignInput } from './sigv4.ts';
export { CredentialIssuer, readSessionPolicy } from './credentials.ts';
export type { CredentialIssuerOptions, ReadCredential } from './credentials.ts';
export { commitPortsOf } from './commit.ts';
export { revertAttemptSnapshot } from './revert.ts';
export type { RevertedSnapshot } from './revert.ts';
export type { CommitPorts } from './commit.ts';
export { IntegrityError, StorageGateway } from './gateway.ts';
export type { AttemptScope, StagedObject } from './gateway.ts';
export { PageReader, defaultPageLimit, maxPageLimit, resultFormat } from './reader.ts';
export type { PageReaderOptions, ResultHeader } from './reader.ts';
export { StorageEnvError, createStorage, readPolarisCredential, storageConfigFromEnv } from './config.ts';
export type { BoundStorage, Storage, StorageConfig } from './config.ts';
export { initPolaris } from './init.ts';
export type { InitOptions, InitResult } from './init.ts';
export { createTableCleaner } from './cleaner.ts';
export { createSnapshotReader } from './snapshot-reader.ts';
export type { SnapshotReadRequest, SnapshotReader } from './snapshot-reader.ts';
export {materializeSharing} from './sharing-read.ts';
export {sharingParquetSupported} from './sharing-parquet.ts';
