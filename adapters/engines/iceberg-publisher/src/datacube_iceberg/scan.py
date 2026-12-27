"""Reading a snapshot (`scan`): the typed lines of a version of the table, to materialize a result. Caller (the

storage gateway) applies policy, columns and line filter in the reading per page; here comes out everything logical schema asks. It
is a confidence usage, never exposed to user code. With `compact` in the order,

the line only takes values (text, boolean or null), in the order of columns: the type of each is that of the schema column. It is the shape of the large inputs of the SQL
(DAT-334) engine, about three times smaller than the typed one. Reading

is in LOTES and for the order limits (`maxRows` and `maxBytes` of NDJSON): above them comes out OutputTooLarge without having loaded the entire snapshot.
"""
import json

import pyarrow as pa

from . import naming
from .schema import OutputTooLarge, arrow_to_typed_rows

# Lines converted at a time: Python memory per batch is limited even if the Arrow batch is large.
CHUNK_ROWS = 2048


class SnapshotNotFound(Exception):
    """The logical snapshot request does not exist in the table (or the table does not have snapshot yet)."""


def iter_scan(catalog, request):
    """Snapshot lines like NDJSON (bytes, one line at a time), in batches, stopping at OutputTooLarge on the `maxRows` and `maxBytes` limits of the order."""
    max_rows = request.get('maxRows')
    max_bytes = request.get('maxBytes')
    compact = request.get('compact') is True
    ident = naming.table_identifier(request['dataset'])
    table = catalog.load_table((ident['namespace'][0], ident['name']))
    logical_id = request.get('snapshotId')
    if logical_id is None:
        current = table.current_snapshot()
        if current is None:
            raise SnapshotNotFound()
        physical = current.snapshot_id
    else:
        physical = int(naming.iceberg_snapshot_id(logical_id))
        if table.snapshot_by_id(physical) is None:
            raise SnapshotNotFound()
    rows, size = 0, 0
    for batch in table.scan(snapshot_id=physical).to_arrow_batch_reader():
        for start in range(0, batch.num_rows, CHUNK_ROWS):
            chunk = pa.Table.from_batches([batch.slice(start, CHUNK_ROWS)])
            for cells in arrow_to_typed_rows(request['schema'], chunk):
                if compact:
                    cells = [cell['value'] for cell in cells]
                line = (json.dumps(cells, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')
                rows += 1
                size += len(line)
                if (max_rows is not None and rows > max_rows) or (max_bytes is not None and size > max_bytes):
                    raise OutputTooLarge('o snapshot passou dos tetos da leitura')
                yield line


def scan(catalog, request):
    """All the snapshot typed lines (each an array of TypedValue). Uses `iter_scan`, then respects `maxRows` and `maxBytes` when the order brings them."""
    return [json.loads(line) for line in iter_scan(catalog, request)]
