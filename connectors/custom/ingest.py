"""Invoke a single-file LakeflowConnect source inside the ingestion worker."""
import contextlib
import datetime
import io
import pathlib
import shutil
import stat
import tempfile
import zipfile
import json
import re
import sys
from collections.abc import Mapping
from types import ModuleType

MAX_TABLES = 1000
MAX_COLUMNS = 200
MAX_ROWS = 100_000
MAX_OFFSET_BYTES = 16_384
COLUMN_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,127}")
DECIMAL = re.compile(r"decimal\((\d+),(\d+)\)")
SPARK_TYPES = {
    "tinyint": "integer",
    "smallint": "integer",
    "int": "integer",
    "bigint": "integer",
    "boolean": "boolean",
    "string": "string",
    "date": "date",
    "timestamp": "timestamp",
    "binary": "binary",
}


def load_connector(source, options, volume_files=False):
    module = ModuleType("_datacube_custom_source")
    sys.modules[module.__name__] = module
    if volume_files:
        module.read_file = read_file
    exec(compile(source, "<custom-connector>", "exec"), module.__dict__)
    return module.LakeflowConnect(options)


def tables_of(connector):
    names = connector.list_tables()
    if not isinstance(names, list) or len(names) > MAX_TABLES:
        raise ValueError("table_list_invalid")
    if any(not isinstance(name, str) or not 1 <= len(name) <= 256 or "\0" in name for name in names):
        raise ValueError("table_name_invalid")
    if len(set(names)) != len(names):
        raise ValueError("table_name_duplicate")
    return names


def logical_schema(schema):
    from pyspark.sql.types import StructType

    if not isinstance(schema, StructType) or not 1 <= len(schema.fields) <= MAX_COLUMNS:
        raise ValueError("schema_invalid")
    names = set()
    columns = []
    for field in schema.fields:
        if not COLUMN_NAME.fullmatch(field.name) or field.name in names:
            raise ValueError("column_name_invalid")
        names.add(field.name)
        kind = field.dataType.simpleString()
        column = {"name": field.name, "nullable": field.nullable}
        decimal = DECIMAL.fullmatch(kind)
        if decimal:
            precision, scale = map(int, decimal.groups())
            if not 1 <= precision <= 18 or not 0 <= scale <= precision:
                raise ValueError("decimal_unsupported")
            column.update(type="decimal", precision=precision, scale=scale)
        elif kind in SPARK_TYPES:
            column["type"] = SPARK_TYPES[kind]
            if kind == "timestamp":
                column["timezone"] = "UTC"
        else:
            raise ValueError("column_type_unsupported")
        columns.append(column)
    return columns


def describe_table(connector, name, table_options):
    if name not in tables_of(connector):
        raise ValueError("table_not_found")
    schema = logical_schema(connector.get_table_schema(name, table_options))
    metadata = connector.read_table_metadata(name, table_options)
    if not isinstance(metadata, Mapping):
        raise ValueError("metadata_invalid")
    mode = metadata.get("ingestion_type")
    if mode not in ("snapshot", "append", "cdc", "cdc_with_deletes"):
        raise ValueError("ingestion_type_invalid")
    names = {column["name"] for column in schema}
    primary_keys = metadata.get("primary_keys") or []
    if not isinstance(primary_keys, list) or any(not isinstance(key, str) or key not in names for key in primary_keys):
        raise ValueError("primary_keys_invalid")
    if len(set(primary_keys)) != len(primary_keys):
        raise ValueError("primary_keys_invalid")
    cursor_field = metadata.get("cursor_field") or None
    if cursor_field is not None and (not isinstance(cursor_field, str) or cursor_field not in names):
        raise ValueError("cursor_field_invalid")
    return {"name": name, "columns": schema, "ingestionType": mode, "primaryKeys": primary_keys, "cursorField": cursor_field}


def bounded_offset(value):
    if not isinstance(value, dict):
        raise ValueError("offset_invalid")
    encoded = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    if len(encoded.encode("utf-8")) > MAX_OFFSET_BYTES:
        raise ValueError("offset_limit")
    return json.loads(encoded)


def table_rows(records, columns):
    names = {column["name"] for column in columns}
    for index, record in enumerate(records):
        if index >= MAX_ROWS:
            raise ValueError("rows_limit")
        if not isinstance(record, dict) or record.keys() != names:
            raise ValueError("record_invalid")
        row = []
        for column in columns:
            value = record[column["name"]]
            if column["type"] == "timestamp" and isinstance(value, datetime.datetime) and value.tzinfo is None:
                value = value.replace(tzinfo=datetime.timezone.utc)
            row.append(value)
        yield row

@contextlib.contextmanager
def connector_libraries(count):
    if not 0 <= count <= 8:
        raise ValueError("libraries_limit")
    if not count:
        yield
        return
    with tempfile.TemporaryDirectory(prefix="custom-libs-") as directory:
        root = pathlib.Path(directory)
        total_bytes = total_entries = 0
        for index in range(count):
            with zipfile.ZipFile(io.BytesIO(read_file(f"wheel-{index}"))) as wheel:
                for entry in wheel.infolist():
                    total_entries += 1
                    total_bytes += entry.file_size
                    if total_entries > 4096 or total_bytes > 8 << 20:
                        raise ValueError("libraries_limit")
                    path = pathlib.PurePosixPath(entry.filename)
                    if (path.is_absolute() or not path.parts or ".." in path.parts
                            or "\\" in entry.filename or stat.S_ISLNK(entry.external_attr >> 16)):
                        raise ValueError("library_path_invalid")
                    if entry.is_dir():
                        continue
                    target = root.joinpath(*path.parts)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with wheel.open(entry) as stream, target.open("xb") as output:
                        shutil.copyfileobj(stream, output, 65536)
        sys.path.insert(2, directory)
        try:
            yield
        finally:
            sys.path.remove(directory)


def main(parameters, secrets):
    config = json.loads(parameters["config"])
    with connector_libraries(config.get("libraryCount", 0)):
        destination = config.get("destination")
        if destination is None:
            return run_connector(parameters["source"], config, secrets)
        tokens = json.loads(secrets["__custom_egress"])
        if config.get("kafkaBroker"):
            wheel = "/opt/datacube-libs/kafka_python-2.3.0-py2.py3-none-any.whl"
            sys.path.insert(0, wheel)
            try:
                with kafka_transport(destination, tokens, gate_socket):
                    return run_connector(parameters["source"], config, secrets)
            finally:
                sys.path.remove(wheel)
        with connector_proxy(destination["host"], destination["port"], destination["tls"], tokens):
            return run_connector(parameters["source"], config, secrets)


def run_connector(source, config, secrets):
    options = dict(config["options"])
    for name, ref in config["secretOptions"].items():
        options[name] = secrets[ref]
    if config.get("managed"):
        # Runtime rest managed connector (DAT-248, slice 3): the spec comes from the config checked by the gateway, never from the connection options.
        options["__managed"] = config["managed"]
    if config.get("kafkaBroker"):
        endpoint = config["destination"]
        options["__broker"] = f"{endpoint['host']}:{endpoint['port']}"
        options["__security_protocol"] = ("SASL_SSL" if "username" in options else "SSL") if endpoint["tls"] else "PLAINTEXT"
    connector = load_connector(source, options, config.get('hl7Volume', False))
    operation = config["operation"]
    if operation == "list":
        return {"tables": tables_of(connector)}
    table, table_options = config["table"], config["tableOptions"]
    description = describe_table(connector, table, table_options)
    if operation == "describe":
        return description
    if operation != "ingest" or description != config["description"]:
        raise ValueError("source_definition_changed")
    mode = description["ingestionType"]
    if mode not in ("snapshot", "append"):
        raise ValueError("ingestion_type_unsupported")
    offset = {} if mode == "snapshot" else bounded_offset(config["offset"])
    records, next_offset = connector.read_table(table, offset, table_options)
    columns = description["columns"]
    rows = list(table_rows(records, columns))
    next_offset = {} if mode == "snapshot" else bounded_offset(next_offset)
    write_parquet(config["dataset"], columns, rows)
    return {"rows": len(rows), "offset": next_offset}
