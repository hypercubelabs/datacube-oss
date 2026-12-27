"""Preparation of a snapshot (`stage`): records data, manifests and manifests list of an attempt and describes the snapshot without moving

`main`.
  Flow: 1. loads (or creates, in the first commit) the dataset table in
  Polaris; 2. gives the basis: the ref `main` needs to be in the expected snapshot (if not BaseMismatch; the real CAS is from the
  publisher); 3. evolves schema, if the logical schema brought new column or relaxed mandatory;
  4. prepares append or replace_snapshot explicit, with the physical id chosen, recording everything
     under `<tabela>/data/runs/<run>/<attempt>/` and `<tabela>/metadata/runs/<run>/<attempt>/`;
  5. DO NOT commit: the catalog captures requirements and updates (catalogs.CaptureCommits);
  6. record the descriptor (stage.json) with snapshot, schema evolution and the list of files with size and SHA-256, and return the
     canonical `metadataDigest` (SHA-256 of the descriptor content).
"""
import base64
import hashlib
import itertools
import json
import sys

from pyiceberg.exceptions import NamespaceAlreadyExistsError, NoSuchNamespaceError, NoSuchTableError, TableAlreadyExistsError
from pyiceberg.io.pyarrow import _check_pyarrow_schema_compatible, _dataframe_to_data_files
from pyiceberg.table.update import AddSchemaUpdate, AddSnapshotUpdate, SetCurrentSchemaUpdate

from . import naming
from .schema import arrow_schema, iceberg_schema, parquet_to_arrow, typed_lines_to_arrow, typed_rows_to_arrow


class BaseMismatch(Exception):
    """The `main` ref is not in the expected snapshot. `current` is the LOGIC id of the current snapshot (or None)."""

    def __init__(self, current):
        super().__init__('Unexpected current table snapshot')
        self.current = current


class AttemptAlreadyStaged(Exception):
    """There is already a descriptor for this run and attempt: reuse another attempt or discard this before (platform/storage)."""


def _logical_of(table, snapshot):
    if snapshot is None:
        return None
    summary = snapshot.summary.additional_properties if snapshot.summary else {}
    return summary.get(naming.SNAPSHOT_ID_KEY, str(snapshot.snapshot_id))


def _load_or_create(catalog, ident, desired):
    identifier = (ident['namespace'][0], ident['name'])
    try:
        return catalog.load_table(identifier)
    except (NoSuchTableError, NoSuchNamespaceError):
        pass
    try:
        catalog.create_namespace(ident['namespace'][0])
    except NamespaceAlreadyExistsError:
        pass
    try:
        return catalog.create_table(identifier, schema=desired, properties={'format-version': '2'})
    except TableAlreadyExistsError:  # another writer created between reading and creating
        return catalog.load_table(identifier)


def _schema_differs(table_schema, desired):
    existing = {field.name: field for field in table_schema.fields}
    for field in desired.fields:
        current = existing.get(field.name)
        if current is None or current.required != field.required or str(current.field_type) != str(field.field_type):
            return True
    return False


def _exists(io, location):
    """Does the descriptor already exist? A S3 that answers 403 (instead of 404) the absent object does not drop the preparation: without the answer, it continues as absent."""
    try:
        return io.new_input(location).exists()
    except OSError:
        sys.stderr.write('warning: I could not verify if the descriptor already exists\n')
        return False


def _sha256_of(io, path):
    with io.new_input(path).open() as handle:
        data = handle.read()
    return hashlib.sha256(data).hexdigest(), len(data)


def stage(catalog, request, lines=None):
    operation = request.get('operation', 'append')
    if operation not in ('append', 'replace_snapshot'):
        raise ValueError('unknown publication operation')
    dataset = request['dataset']
    run_id = request['runId']
    attempt_id = request['attemptId']
    snapshot_id = request['snapshotId']
    expected = request.get('expectedSnapshotId')
    logical = request['schema']
    ident = naming.table_identifier(dataset)
    physical_id = int(naming.iceberg_snapshot_id(snapshot_id))
    desired = iceberg_schema(logical)
    # The output is checked against the declared schema before any effect: crooked request or Parquet that does not confer creates no table or saves file.
    # `lines` is the exception: lines come from the platform itself and are checked while attempt files are recorded before the descriptor.
    if ('rows' in request) + ('parquet' in request) + (lines is not None) != 1:
        raise ValueError('the request brings rows (typed lines), parquet (base64 file) or one line at a time, one of the three')
    if lines is not None:
        tables = typed_lines_to_arrow(logical, lines)
    elif 'parquet' in request:
        rows = parquet_to_arrow(logical, base64.b64decode(request['parquet'], validate=True))
    else:
        rows = typed_rows_to_arrow(logical, request['rows'])
    if lines is None:
        tables = [rows]

    table = _load_or_create(catalog, ident, desired)
    main = table.current_snapshot()
    expected_physical = None if expected is None else int(naming.iceberg_snapshot_id(expected))
    if (main.snapshot_id if main else None) != expected_physical:
        raise BaseMismatch(_logical_of(table, main))

    location = table.location().rstrip('/')
    scheme, rest = location.split('://', 1)
    bucket, _, table_key = rest.partition('/')
    root = '%s://%s' % (scheme, bucket)  # s3://bucket in product; file:// in tests with local warehouse
    paths = naming.attempt_paths(table_key, run_id, attempt_id)
    descriptor_location = '%s/%s' % (root, paths['descriptor'])
    if _exists(table.io, descriptor_location):
        raise AttemptAlreadyStaged()

    # Attempt Layout: Only in memory of this call (the captured commit does not take property of any table).
    properties = dict(table.metadata.properties)
    properties['write.data.path'] = '%s/data/runs/%s/%s' % (location, naming.safe(run_id), naming.safe(attempt_id))
    properties['write.metadata.path'] = '%s/metadata/runs/%s/%s' % (location, naming.safe(run_id), naming.safe(attempt_id))
    properties['write.object-storage.enabled'] = 'false'
    table.metadata = table.metadata.model_copy(update={'properties': properties})

    transaction = table.transaction()
    schema_changed = _schema_differs(table.schema(), desired)
    if schema_changed:
        with transaction.update_schema() as update:
            update.union_by_name(desired)
    _check_pyarrow_schema_compatible(transaction.table_metadata.schema(), provided_schema=arrow_schema(logical), format_version=transaction.table_metadata.format_version)

    summary = {naming.SNAPSHOT_ID_KEY: snapshot_id, naming.RUN_ID_KEY: run_id, naming.ATTEMPT_ID_KEY: attempt_id, 'datacube.operation': operation}
    data_files, total = [], 0
    # A single OVERWRITE snapshot: removes all live files from the base and adds new files to the same manifest list.
    # The old files continue in the history; no object delete or main advance occurs in the preparation.
    producer = transaction.update_snapshot(snapshot_properties=summary).overwrite() if operation == 'replace_snapshot' else transaction._append_snapshot_producer(summary)
    # Data files are saved before opening the snapshot: exiting the block below by error would also close it.
    counter = itertools.count(0)
    for rows in tables:
        total += rows.num_rows
        if rows.num_rows > 0:
            data_files.extend(_dataframe_to_data_files(table_metadata=transaction.table_metadata, write_uuid=producer.commit_uuid, df=rows, io=table.io, counter=counter))
    with producer as append_files:
        # The physical id of the snapshot is chosen here (naming.py rule), not drawn by PyIceberg.
        append_files._snapshot_id = physical_id
        if operation == 'replace_snapshot' and main is not None:
            for task in table.scan(snapshot_id=main.snapshot_id).plan_files():
                append_files.delete_data_file(task.file)
        for data_file in data_files:
            append_files.append_data_file(data_file)
    transaction.commit_transaction()
    if catalog.captured is None:
        raise RuntimeError('catalog did not capture commit (use CaptureCommits)')
    _, updates = catalog.captured
    snapshot_updates = [update for update in updates if isinstance(update, AddSnapshotUpdate)]
    if len(snapshot_updates) != 1 or snapshot_updates[0].snapshot.snapshot_id != physical_id:
        raise RuntimeError('PyIceberg did not produce snapshot with the chosen physical id')
    snapshot = snapshot_updates[0].snapshot
    schema_update = None
    added = [update for update in updates if isinstance(update, AddSchemaUpdate)]
    if added:
        current = [update for update in updates if isinstance(update, SetCurrentSchemaUpdate)]
        if len(added) != 1 or len(current) != 1:
            raise RuntimeError('unexpected schema evolution')
        schema_json = json.loads(added[0].schema_.model_dump_json(by_alias=True, exclude_none=True))
        schema_update = {'schema': schema_json, 'lastColumnId': int(added[0].schema_.highest_field_id)}

    # Files of this attempt: data, new manifests and the list of manifests (the inherited manifests are left out).
    written = [data_file.file_path for data_file in data_files]
    written += [manifest.manifest_path for manifest in snapshot.manifests(table.io) if manifest.manifest_path.startswith('%s/%s' % (root, paths['metadata']))]
    written.append(snapshot.manifest_list)
    if len(written) > naming.MAX_STAGED_FILES:
        raise ValueError('o attempt gravaria %d arquivos; o máximo é %d (divida a saída em mais de um commit)' % (len(written), naming.MAX_STAGED_FILES))
    files = []
    for path in written:
        digest, size = _sha256_of(table.io, path)
        files.append({'path': path, 'size': size, 'sha256': digest})

    summary_out = {'operation': snapshot.summary.operation.value, **snapshot.summary.additional_properties}
    content = {
        'version': 1,
        'dataset': {'tenantId': dataset['tenantId'], 'workspaceId': dataset['workspaceId'], 'id': dataset['id']},
        'table': {'namespace': ident['namespace'], 'name': ident['name'], 'uuid': str(table.metadata.table_uuid), 'location': location},
        'runId': run_id,
        'attemptId': attempt_id,
        'snapshotId': snapshot_id,
        'expectedSnapshotId': expected,
        'snapshot': {
            'id': str(snapshot.snapshot_id),
            'parentId': None if snapshot.parent_snapshot_id is None else str(snapshot.parent_snapshot_id),
            'sequenceNumber': snapshot.sequence_number,
            'timestampMs': snapshot.timestamp_ms,
            'manifestList': snapshot.manifest_list,
            'summary': summary_out,
            'schemaId': snapshot.schema_id,
        },
        'schemaUpdate': schema_update,
        'files': files,
    }
    descriptor = {'content': content, 'digest': naming.digest(content)}
    body = json.dumps(descriptor, sort_keys=True, ensure_ascii=False).encode('utf-8')
    with table.io.new_output(descriptor_location).create(overwrite=True) as handle:
        handle.write(body)
    return {'snapshotId': snapshot_id, 'icebergSnapshotId': str(snapshot.snapshot_id), 'metadataDigest': descriptor['digest'], 'descriptor': descriptor_location, 'files': len(files), 'rows': total}
