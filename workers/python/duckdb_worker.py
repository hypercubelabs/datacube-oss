"""Run a single DuckDB query over dispatcher-supplied tables and return typed results (DAT-39, A12).

The worker uses the python-sandbox container and the worker.py supervisor for resource limits, CPU and memory
failure reporting and the output protocol. The child process loads the inputs into an in-memory DuckDB database,
locks its configuration and runs one SELECT. DuckDB comes from the hash-pinned wheel mounted read-only at
/opt/datacube-libs (see adapters/engines/duckdb/install_libs.py). The image itself does not contain DuckDB.

The dispatcher revalidates the run principal’s policy while reading each page (SEC-02). Only permitted rows
and columns reach DuckDB, so queries cannot filter, sort, join or count inaccessible data.

Isolation measures include the following.
1. Accept only a single SELECT statement. Reject ATTACH, INSTALL, LOAD, COPY, EXPORT, PRAGMA, SET, CREATE, INSERT and CALL.
2. Set enable_external_access to false to block local files and URLs, including read_csv, glob and httpfs.
3. Disable automatic installation and loading of extensions as well as community extensions.
4. Disable LocalFileSystem and leave temp_directory empty. The query fails if memory runs out instead of spilling to disk.
5. Set lock_configuration after loading inputs to prevent SQL from changing these settings.
6. Use one thread and set memory_limit below the container limit.
7. Run as an unprivileged user without network access or capabilities. The root filesystem is read-only.
   Only /tmp is writable, on a noexec tmpfs. The sandbox limits processes, memory, CPU and elapsed time.

The worker.py job protocol uses the following fields.
`{"v":1,"source":"<SQL>","entrypoint":"query","parameters":{name:TypedValue},"secrets":{},"inputs":{"<dataset>":{"schema":LogicalSchema,"rows":[TypedValue]}},
"tables":[{"name":"<dataset>","schema":LogicalSchema,"size":N}],"limits":{"cpuSeconds":N,"outputBytes":N,"fileBytes":N,"memoryBytes":N,"threads":N,"maxRows":N}}`

The compact result contains `columns` (name, type, nullable and optional precision, scale and timezone) and `rows`.
Values use text except for JSON booleans and null. Timestamps use UTC with Z and binary data uses base64.
The dispatcher expands values into TypedValue. Quote dataset names such as "pedidos-2026" and use named parameters
such as $minimum. DOUBLE, FLOAT and REAL map to double with round-trip text precision. NaN and infinity become null.
Cast unsupported types such as INTERVAL, LIST and STRUCT to DECIMAL(p,s) or text. Use AS to give each result
column a unique name that is a valid contract identifier.

With `tables` (DAT-334), each table follows the job JSON and any `files` in list order. Read `size` bytes per table
as compact NDJSON, one array of text, booleans or nulls per row in column order. The child loads one chunk from
stdin at a time to avoid buffering the entire table in Python. Inline typed rows in `inputs` are also supported.

On query errors, stdout carries a single line with v=1, ok=false and an error object containing class and message.
The message comes from describe_error or QueryRefused. Exit codes follow worker.py conventions.
0 means success, 10 query error, 11 oversized result, 12 missing DuckDB, 14 memory limit and 15 CPU limit.
"""
import base64
import datetime
import importlib.util
import json
import os
import re
import sys

# The command runs with -I (without the script directory on the import path): the supervisor comes from the same folder, mounted read only.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import worker as base  # noqa: E402

# Libraries mount point: the same as adapters/engines/duckdb/adapter.json (runtime.libs.mountPoint; a dispatcher test checks out).
LIBS_DIR = "/opt/datacube-libs"
MIB = 1 << 20
DEFAULT_MAX_ROWS = 100_000
# Maximum job entry: tables travel on it. Equal to sandbox.stdinMaxBytes of adapters/engines/duckdb/adapter.json (dispatcher checks the size before creating container).
MAX_JOB_BYTES = 16 * MIB
DEFAULT_MEMORY_BYTES = 256 * MIB
# Part of the container limit that DuckDB can use; the rest is from the interpreter, the mapped library, the job and the construction result.
MEMORY_SHARE = 0.4
MIN_MEMORY_LIMIT = 32 * MIB
# Lines by INSERT when loading entries and by searching the result.
INSERT_ROWS = 1000
FETCH_ROWS = 1000
# Query profile (DAT-275, SQL-24): Profile limits per operator that goes next to the result (QueryProfile contract).
PROFILE_OPERATORS = 500
PROFILE_DETAILS = 16
PROFILE_TEXT = 512

IDENTIFIER = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$")
INTEGER_TEXT = re.compile(r"^-?(0|[1-9][0-9]{0,39})$")
DECIMAL_TEXT = re.compile(r"^-?(0|[1-9][0-9]*)(\.[0-9]+)?$")
DATE_TEXT = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
TIMESTAMP_TEXT = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$")
DOUBLE_TEXT = re.compile(r"^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$")
DECIMAL_TYPE = re.compile(r"^DECIMAL\(([0-9]+),\s*([0-9]+)\)$")
INTEGER_TYPES = frozenset({"TINYINT", "SMALLINT", "INTEGER", "BIGINT", "HUGEINT", "UTINYINT", "USMALLINT", "UINTEGER", "UBIGINT", "UHUGEINT"})
DOUBLE_TYPES = frozenset({"DOUBLE", "FLOAT", "REAL"})
TIMESTAMP_TYPES = frozenset({"TIMESTAMP", "TIMESTAMP WITH TIME ZONE", "TIMESTAMP_S", "TIMESTAMP_MS", "TIMESTAMP_NS"})


class QueryRefused(Exception):
    """Query or entries are not accepted (instruction that is not SELECT, type without equivalent, invalid column name...). Query error (10). The message is

    ours (fixed text, without data) and goes to the user; `error_class` is one of the classes of the contract (Problem.errorClass)."""

    def __init__(self, message, error_class="other"):
        super().__init__(message)
        self.error_class = error_class


# DuckDB error class: first by the message prefix ("Binder Error: ..."), then by the exception name.
DUCKDB_PREFIXES = (("Parser Error", "parse"), ("Binder Error", "binder"), ("Catalog Error", "catalog"), ("Conversion Error", "conversion"), ("Constraint Error", "constraint"),
                   ("Out of Range Error", "out_of_range"), ("Invalid Input Error", "invalid_input"), ("Not implemented Error", "unsupported_statement"),
                   ("Invalid Type Error", "unsupported_type"), ("Mismatch Type Error", "unsupported_type"))
DUCKDB_NAMES = {"ParserException": "parse", "BinderException": "binder", "CatalogException": "catalog", "ConversionException": "conversion", "ConstraintException": "constraint",
                "OutOfRangeException": "out_of_range", "InvalidInputException": "invalid_input", "NotImplementedException": "unsupported_statement",
                "InvalidTypeException": "unsupported_type", "TypeMismatchException": "unsupported_type"}
# These errors can include data values (e.g. "Could not convert string 'abc' to INT32"). Strip the quoted values.
DATA_CLASSES = frozenset({"conversion", "constraint", "out_of_range", "invalid_input", "other"})
QUOTED_VALUE = re.compile(r"'[^'\n]*'")
INTERNAL_SUGGESTION = re.compile(r"\n?Did you mean \"(?:pg_|duckdb_|sqlite_|information_schema)[^\"\n]*\"\?")
GENERIC_ERROR = "The query could not run."


def describe_error(error):
    """(class, short message) of the query error that the user sees. Only QueryRefused (our text) and errors from DuckDB itself lead text; any other exception is generic error. The DuckDB

    message cites identifiers and the SQL excerpt of the User (line and position), which is what it needs to correct; the server only gave the engine what the policy allows it, so table
    and column names are the ones that it already sees. Other than this: value of data between quotation marks disappears in the data classes, the list of candidate functions and suggestions
    for internal objects of DuckDB come out, absolute paths come out and the size is limited (500)."""
    if isinstance(error, QueryRefused):
        return error.error_class, base.clean_message(str(error)) or GENERIC_ERROR
    if type(error).__module__ not in ("_duckdb", "duckdb") and not type(error).__module__.startswith("duckdb."):
        return "other", GENERIC_ERROR
    text = str(error)
    if text.startswith("Invalid Input Error: Python exception occurred while executing the UDF:"):
        # UDF failure registered by us: the message already comes in the reference format (UDF_USER_CODE_ERROR, SQLSTATE 39000), clean and with a maximum of 500 characters.
        if UDF_FAILURE:
            return "function", UDF_FAILURE[0]
        return "function", base.clean_message(text)[:500] or GENERIC_ERROR
    kind = next((name for prefix, name in DUCKDB_PREFIXES if text.startswith(prefix)), DUCKDB_NAMES.get(type(error).__name__, "other"))
    text = INTERNAL_SUGGESTION.sub("", text)
    cut = text.find("\n\tCandidate")
    if cut >= 0:
        text = text[:cut]
    if kind in DATA_CLASSES:
        text = QUOTED_VALUE.sub("'…'", text)
    return kind, base.clean_message(text) or GENERIC_ERROR


class ResultTooLarge(Exception):
    """Lines or bytes of the result above the limit: too large output (11)."""


def quote(text):
    """SQL text literal. Only the simple quote is special in DuckDB (no escape by inverted bar); NUL does not fit in literal."""
    if "\x00" in text:
        raise QueryRefused("Text with a NUL character.")
    return "'" + text.replace("'", "''") + "'"


def identifier(name):
    if "\x00" in name:
        raise QueryRefused("Name with a NUL character.")
    return '"' + name.replace('"', '""') + '"'


def column_type(column):
    """DuckDB type of logical column (BIGINT for the 64-bit Iceberg integer; TIMESTAMPTZ instant in UTC)."""
    kind = column["type"]
    if kind == "string":
        return "VARCHAR"
    if kind == "integer":
        return "BIGINT"
    if kind == "double":
        return "DOUBLE"
    if kind == "decimal":
        precision, scale = column["precision"], column["scale"]
        if not (isinstance(precision, int) and isinstance(scale, int) and 1 <= precision <= 38 and 0 <= scale <= precision):
            raise QueryRefused("Invalid decimal value.")
        return "DECIMAL(%d,%d)" % (precision, scale)
    if kind == "boolean":
        return "BOOLEAN"
    if kind == "date":
        return "DATE"
    if kind == "timestamp":
        return "TIMESTAMPTZ"
    if kind == "binary":
        return "BLOB"
    if kind == "geometry":
        return "VARCHAR"
    raise QueryRefused("Unknown column type.")


def literal(cell, column):
    """Typed cell -> literal SQL. The value is checked against the column type before turning text: nothing that the data brings comes out of the literal quote."""
    kind = cell["type"]
    if kind == "null":
        return "NULL"
    if kind != column["type"]:
        raise QueryRefused("A cell does not match its column type.")
    value = cell["value"]
    if kind == "string" or kind == "geometry":
        return quote(value)
    if kind == "integer":
        if not isinstance(value, str) or not INTEGER_TEXT.match(value):
            raise QueryRefused("Invalid integer value.")
        return value
    if kind == "decimal":
        if not isinstance(value, str) or not DECIMAL_TEXT.match(value) or len(value) > 128:
            raise QueryRefused("Invalid decimal value.")
        return value
    if kind == "boolean":
        if not isinstance(value, bool):
            raise QueryRefused("Invalid boolean value.")
        return "TRUE" if value else "FALSE"
    if kind == "date":
        return quote(datetime.date.fromisoformat(value).isoformat())
    if kind == "timestamp":
        instant = datetime.datetime.fromisoformat(value)
        if instant.tzinfo is None:
            raise QueryRefused("Timestamp without a time zone.")
        return quote(instant.astimezone(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f+00"))
    if kind == "binary":
        base64.b64decode(value, validate=True)
        return "from_base64(" + quote(value) + ")"
    raise QueryRefused("Unknown cell type.")


CLEAN_ROOM_NAME = re.compile(r"^([a-z][a-z0-9_]{0,62})\.([a-z][a-z0-9_]{0,62})$")


def table_target(connection, name, clean_room=False):
    """Clean Room input (job with `cleanRoom` mark) arrives as `colaborador.alias`: turns the `colaborador` scheme with the `alias` table, as the SQL of the notebook writes it. In common run, and for any other name, it is worth the dataset table."""
    found = CLEAN_ROOM_NAME.match(name) if clean_room else None
    if not found:
        return identifier(name)
    connection.execute("CREATE SCHEMA IF NOT EXISTS %s" % identifier(found.group(1)))
    return "%s.%s" % (identifier(found.group(1)), identifier(found.group(2)))


def load_inputs(connection, inputs, clean_room=False):
    """A table per input dataset, named by the dataset id, with lines already filtered by the server. INSERT with batch literals: the DuckDB parameter link costs ~0.5 ms per value."""
    for name, entry in inputs.items():
        columns = entry["schema"]["columns"]
        if not isinstance(name, str) or not IDENTIFIER.match(name) or not columns or len({column["name"].lower() for column in columns}) != len(columns):
            raise QueryRefused("Invalid input table.")
        names = [identifier(column["name"]) for column in columns]
        target = table_target(connection, name, clean_room)
        connection.execute("CREATE TABLE %s (%s)" % (target, ", ".join("%s %s" % (n, column_type(column)) for n, column in zip(names, columns))))
        rows = entry["rows"]
        for start in range(0, len(rows), INSERT_ROWS):
            tuples = []
            for row in rows[start:start + INSERT_ROWS]:
                if len(row) != len(columns):
                    raise QueryRefused("A row has the wrong number of columns.")
                tuples.append("(" + ",".join(literal(cell, column) for cell, column in zip(row, columns)) + ")")
            connection.execute("INSERT INTO %s VALUES %s" % (target, ",".join(tuples)))


def load_tables(connection, tables, stream, clean_room=False):
    """Compact NDJSON entries, already filtered by the server: DuckDB itself separates the lines and converts each value to the column type. The data goes as PARAMETER, never in SQL text."""
    if not base.valid_tables(tables):
        raise ValueError("invalid input tables")
    for entry in tables:
        name, columns, size = entry["name"], entry["schema"]["columns"], entry["size"]
        if not isinstance(name, str) or not IDENTIFIER.match(name) or not columns or len({column["name"].lower() for column in columns}) != len(columns) or type(size) is not int or size < 0:
            raise QueryRefused("Invalid input table.")
        kinds = [column_type(column) for column in columns]
        target = table_target(connection, name, clean_room)
        connection.execute("CREATE TABLE %s (%s)" % (target, ", ".join("%s %s" % (identifier(column["name"]), kind) for column, kind in zip(columns, kinds))))
        values = ", ".join(("from_base64(cells[%d])" if kind == "BLOB" else "CAST(cells[%d] AS " + kind + ")") % (index + 1) for index, kind in enumerate(kinds))
        insert = "INSERT INTO %s SELECT %s FROM (SELECT from_json(unnest(string_split(CAST($1 AS VARCHAR), chr(10))), '[\"VARCHAR\"]') AS cells)" % (target, values)
        for chunk in base.table_chunks(stream, size):
            connection.execute(insert, [chunk.decode("utf-8")])


def hardened_config(limits):
    memory = max(MIN_MEMORY_LIMIT, int(limits.get("memoryBytes", DEFAULT_MEMORY_BYTES) * MEMORY_SHARE))
    threads = limits.get("threads", 1)
    if not isinstance(threads, int) or threads < 1:
        raise ValueError("invalid threads")
    return {
        "enable_external_access": False,
        "autoinstall_known_extensions": False,
        "autoload_known_extensions": False,
        "allow_community_extensions": False,
        "allow_unsigned_extensions": False,
        "threads": threads,
        "memory_limit": "%dMiB" % (memory // MIB),
        "temp_directory": "",
        "preserve_insertion_order": True,
    }


def open_connection(duckdb, limits):
    config = hardened_config(limits)
    if duckdb.__version__.startswith("2."):
        config.update(allow_persistent_secrets=False, allow_unredacted_secrets=False)
    connection = duckdb.connect(":memory:", config=config)
    # Deep-sea defense beyond enable_external_access: the local file system is turned off and SQL does not see Python variables.
    connection.execute("SET disabled_filesystems = 'LocalFileSystem'")
    connection.execute("SET python_enable_replacements = false")
    connection.execute("SET TimeZone = 'UTC'")
    return connection


def first_keyword(sql):
    """First word of instruction, after spaces, comments (-- and /**/, this with nesting, like DuckDB) and opening brackets. None if there is no word or if the
    comment does not close. Linear scan, no regular expression (no backtracking): PRAGMA is refused even when DuckDB classifies it as SELECT (PRAGMA database_list)."""
    i, n = 0, len(sql)
    while i < n:
        if sql[i].isspace() or sql[i] == "(":
            i += 1
        elif sql.startswith("--", i):
            end = sql.find("\n", i)
            i = n if end < 0 else end + 1
        elif sql.startswith("/*", i):
            depth, i = 1, i + 2
            while i < n and depth:
                if sql.startswith("/*", i):
                    depth, i = depth + 1, i + 2
                elif sql.startswith("*/", i):
                    depth, i = depth - 1, i + 2
                else:
                    i += 1
            if depth:
                return None
        else:
            break
    end = i
    while end < n and (("a" <= sql[end] <= "z") or ("A" <= sql[end] <= "Z") or sql[end] == "_"):
        end += 1
    return sql[i:end] if end > i else None


# CREATE TABLE as SELECT and INSERT have no path governed from the editor (snapshot commit, catalog, lineage and writing permission):
# the refusal points to the path that records table from SQL, the pipeline ETL. Texts of the screen in english (brava de i18n).
WRITE_REFUSED = ("The SQL editor only runs SELECT queries; CREATE TABLE AS SELECT and INSERT cannot run here. "
                 "To write tables from a query, use Jobs & Pipelines > Create > ETL pipeline: each SQL file becomes a table.")


def single_select(duckdb, connection, sql):
    """Exactly one instruction, of the type SELECT. Returns the name of the parameters it uses."""
    statements = connection.extract_statements(sql)
    if len(statements) == 1 and statements[0].type in (duckdb.StatementType.CREATE, duckdb.StatementType.INSERT):
        raise QueryRefused(WRITE_REFUSED, "unsupported_statement")
    if len(statements) != 1 or statements[0].type != duckdb.StatementType.SELECT:
        raise QueryRefused("Only a single SELECT statement is allowed.", "unsupported_statement")
    keyword = first_keyword(sql)
    if keyword is None or keyword.upper() == "PRAGMA":
        raise QueryRefused("PRAGMA is not a query.", "unsupported_statement")
    return set(statements[0].named_parameters)


def result_column(name, type_text):
    """(the logical column of the result, projection expression that delivers the value as texto/boolean/nulo). Type without equivalent in the contract is error of the query."""
    quoted = identifier(name)
    column = {"name": name, "nullable": True}
    if type_text in INTEGER_TYPES:
        return {**column, "type": "integer"}, "CAST(%s AS VARCHAR)" % quoted
    match = DECIMAL_TYPE.match(type_text)
    if match:
        return {**column, "type": "decimal", "precision": int(match.group(1)), "scale": int(match.group(2))}, "CAST(%s AS VARCHAR)" % quoted
    if type_text in DOUBLE_TYPES:
        # Short and exact float text (the one from DuckDB itself: 1.5, 0.1, 1e+20, 1.5e-07); NaN and Infinity have been null (the contract does not have them).
        return {**column, "type": "double"}, "CASE WHEN isfinite(%s) THEN CAST(%s AS VARCHAR) END" % (quoted, quoted)
    if type_text == "VARCHAR":
        return {**column, "type": "string"}, quoted
    if type_text == "BOOLEAN":
        return {**column, "type": "boolean"}, quoted
    if type_text == "DATE":
        return {**column, "type": "date"}, "CAST(%s AS VARCHAR)" % quoted
    if type_text == "BLOB":
        return {**column, "type": "binary"}, "to_base64(%s)" % quoted
    if type_text in TIMESTAMP_TYPES:
        return {**column, "type": "timestamp", "timezone": "UTC"}, "strftime(CAST(%s AS TIMESTAMP), '%%Y-%%m-%%dT%%H:%%M:%%S.%%fZ')" % quoted
    raise QueryRefused("Column type with no equivalent in the result (%s): CAST it to DECIMAL(p,s), DOUBLE, text, date or integer." % type_text.split("(")[0][:40], "unsupported_type")


def check_cell(value, kind):
    """Defense against what DuckDB returns outside the contract (infinite dates, for example): the value needs to have the type shape."""
    if value is None:
        return None
    if kind == "boolean":
        if not isinstance(value, bool):
            raise QueryRefused("Invalid boolean value.")
        return value
    if not isinstance(value, str):
        raise QueryRefused("Invalid value in the result.")
    # NUL does not fit in the jsonb of PostgreSQL (22P05) or in contract text: clean query error here, before commit (the catalogue refuses again).
    if chr(0) in value:
        raise QueryRefused("Text with a NUL character in the result.")
    pattern = {"integer": INTEGER_TEXT, "decimal": DECIMAL_TEXT, "double": DOUBLE_TEXT, "date": DATE_TEXT, "timestamp": TIMESTAMP_TEXT}.get(kind)
    if pattern is not None and not pattern.match(value):
        raise QueryRefused("A value in the result does not match its type.")
    return value


def result_names(names):
    """Names of the result as contract identifiers, unique without distinction of cash, in the original order."""
    used, shown = set(), []
    for name in names:
        base_name = re.sub(r"[^A-Za-z0-9_.:-]+", "_", name.replace("*", "star")).strip("_.:-")[:120] or "col"
        candidate, n = base_name, 0
        while candidate.lower() in used:
            n += 1
            candidate = "%s_%d" % (base_name, n)
        used.add(candidate.lower())
        shown.append(candidate)
    return shown


def execute_query(duckdb, connection, job, limits):
    """Turn SELECT and return the compact result. Blow ResultTooLarge above maxRows or outputBytes (the final JSON)."""
    sql = job["source"]
    needed = single_select(duckdb, connection, sql)
    parameters = {name: base.typed(item) for name, item in job["parameters"].items()}
    missing = needed - set(parameters)
    if missing:
        raise QueryRefused("A query parameter has no value.", "invalid_parameter")
    bound = {name: parameters[name] for name in needed}
    relation = connection.sql(sql, params=bound)
    names = list(relation.columns)
    if not names:
        raise QueryRefused("The query returns no columns.", "binder")
    # As in the reference, SELECT* of a join (pedido_id twice) and count(*) without working: the displayed name becomes
    # a contract identifier, unique without box distinction (pedido_id, pedido_id_1; count(*) turns count_star).
    shown = result_names(names)
    described = [result_column(name, str(type_)) for name, type_ in zip(shown, relation.types)]
    columns = [item[0] for item in described]
    # The projection reads by position (#n): the original name may be repeated or not be identifier.
    projected = relation.project(", ".join("%s AS %s" % (expression.replace(identifier(column["name"]), "#%d" % (index + 1)), identifier(column["name"]))
                                           for index, (column, expression) in enumerate(described)))
    # DuckDB 2.0 uses the output of run to keep the position between batches.
    result = projected if hasattr(type(projected), "fetchmany") else connection.execute(projected.sql_query(), bound)
    max_rows = limits.get("maxRows", DEFAULT_MAX_ROWS)
    budget = limits["outputBytes"]
    rows, size = [], len(json.dumps(columns, ensure_ascii=False, separators=(",", ":"))) + 64
    while True:
        batch = result.fetchmany(FETCH_ROWS)
        if not batch:
            break
        for row in batch:
            cells = [check_cell(value, column["type"]) for value, column in zip(row, columns)]
            size += len(json.dumps(cells, ensure_ascii=False, allow_nan=False, separators=(",", ":"))) + 1
            rows.append(cells)
        if len(rows) > max_rows or size > budget:
            raise ResultTooLarge()
    return {"columns": columns, "rows": rows}


def profile_count(value):
    """DuckDB count as a whole of the contract (0 if missing or coming outside the type)."""
    return value if type(value) is int and 0 <= value <= 9007199254740991 else 0


def profile_micros(seconds):
    """Seconds (DuckDB float) in whole microseconds."""
    return min(9007199254740991, max(0, round(seconds * 1_000_000))) if type(seconds) in (int, float) and seconds == seconds and seconds not in (float("inf"), float("-inf")) else 0


def profile_text(value):
    text = ", ".join(str(item) for item in value) if isinstance(value, list) else str(value)
    text = "".join(ch for ch in text if ch >= " " or ch == "\n").strip()
    return text[:PROFILE_TEXT] or "-"


def query_profile(connection, row_count):
    """Profile per operator of the query that has just run, such as DuckDB measures it (profiling_mode standard): time, lines leaving each operator,
    lines read in the scan and plane details (table, filters, projections). Preorder flat list, each operator with the parent index. Time
    in microseconds. None if DuckDB does not deliver the profile: the query does not fail for that."""
    try:
        info = json.loads(connection.get_profiling_information(format="json"))
    except Exception:  # noqa: BLE001 - return the result even if profiling fails
        return None
    if not isinstance(info, dict):
        return None
    operators, truncated = [], False
    # DuckDB 2.0 groups query operators and metrics and system into separate objects.
    structured = isinstance(info.get("operator"), list)
    roots = info.get("operator") if structured else info.get("children") or []
    stack = [(child, None) for child in reversed(roots) if isinstance(child, dict)]
    while stack:
        node, parent = stack.pop()
        if len(operators) == PROFILE_OPERATORS:
            truncated = True
            break
        extra = node.get("extra_info") if isinstance(node.get("extra_info"), dict) else {}
        if structured:
            # Dynamic filters can materialize table values in the plane description.
            extra = {key: value for key, value in extra.items() if key != "Dynamic Filters"}
        details = [{"key": str(key)[:128] or "-", "value": profile_text(value)} for key, value in list(extra.items())[:PROFILE_DETAILS]]
        index = len(operators)
        name = node.get("type") if structured else node.get("operator_name") or node.get("operator_type")
        operators.append({
            "id": index, "parent": parent, "name": (str(name or "OPERATOR").strip() or "OPERATOR")[:128],
            "timeUs": profile_micros(node.get("timing" if structured else "operator_timing")),
            "rows": profile_count(node.get("intermediate_rows" if structured else "operator_cardinality")),
            "rowsScanned": profile_count(node.get("rows_scanned" if structured else "operator_rows_scanned")), "details": details,
        })
        stack.extend((child, index) for child in reversed(node.get("children") or []) if isinstance(child, dict))
    if not operators:
        return None
    if structured:
        query, system = info.get("query") or {}, info.get("system") or {}
        return {
            "totalTimeUs": profile_micros(query.get("total_time")), "cpuTimeUs": profile_micros(query.get("cpu_time")),
            "rowsReturned": row_count, "rowsScanned": profile_count(query.get("total_rows_scanned")),
            "peakMemoryBytes": profile_count(system.get("peak_buffer_memory")), "truncated": truncated, "operators": operators,
        }
    return {
        "totalTimeUs": profile_micros(info.get("latency")), "cpuTimeUs": profile_micros(info.get("cpu_time")), "rowsReturned": profile_count(info.get("rows_returned")),
        "rowsScanned": profile_count(info.get("cumulative_rows_scanned")), "peakMemoryBytes": profile_count(info.get("system_peak_buffer_memory")),
        "truncated": truncated, "operators": operators,
    }


UDF_NAME = re.compile(r"^dc_udf_[0-9]{1,2}$")
UDF_FULL_NAME = re.compile(r"^[a-z0-9][a-z0-9_]{0,62}\.[a-z0-9][a-z0-9_]{0,62}\.[a-z_][a-z0-9_]{0,254}$")
UDF_ARG = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
UDF_DECIMAL = re.compile(r"^DECIMAL\(([0-9]{1,2}),([0-9]{1,2})\)$")
UDF_PLAIN_TYPES = frozenset({"VARCHAR", "BIGINT", "INTEGER", "SMALLINT", "DOUBLE", "BOOLEAN", "DATE", "TIMESTAMP"})
MAX_UDFS = 20
MAX_UDF_SOURCE = 16000
UDF_FILENAME = "<udfbody>"  # file name in stacktrack, as in reference
UDF_MAIN = "main"  # the scalar function is called `main` in stacktrack, as in the reference
UDF_SQLSTATE = "39000"
UDF_STYLES = frozenset({"row", "pandas"})


def valid_udf_type(text):
    """Type SQL accepted in the parameters and return of UDF: the simple and DECIMAL(p,s) with 1 <= p <= 38 and 0 <= s <= p."""
    if not isinstance(text, str):
        return False
    if text in UDF_PLAIN_TYPES:
        return True
    found = UDF_DECIMAL.match(text)
    return bool(found) and 1 <= int(found.group(1)) <= 38 and int(found.group(2)) <= int(found.group(1))


def arrow_type(pyarrow, text):
    """Type of UDF SQL pyarrow (the same as the reference uses to convert return)."""
    plain = {"VARCHAR": pyarrow.string(), "BIGINT": pyarrow.int64(), "INTEGER": pyarrow.int32(), "SMALLINT": pyarrow.int16(), "DOUBLE": pyarrow.float64(),
             "BOOLEAN": pyarrow.bool_(), "DATE": pyarrow.date32(), "TIMESTAMP": pyarrow.timestamp("us")}
    if text in plain:
        return plain[text]
    found = UDF_DECIMAL.match(text)
    return pyarrow.decimal128(int(found.group(1)), int(found.group(2)))


class UdfFailure(Exception):
    """UDF failed: the message in the reference format goes to UDF_FAILURE and the entire query fails (no partial lines)."""


UDF_FAILURE = []  # first UDF failure of the process (a process runs a query)


def udf_message(full_name, kind, error_text, frames):
    """[UDF_USER_CODE_ERROR.<GENERIC.RESULT_CONVERSION>] in the reference format, with SQLSTATE 39000 at the end and maximum 500 characters (SQLSTATE is never cut)."""
    if kind == "RESULT_CONVERSION":
        head = "[UDF_USER_CODE_ERROR.RESULT_CONVERSION] Execution of function %s failed. Consider changing the function to return a value that fits the return type.\n== Error ==\n" % full_name
    else:
        head = "[UDF_USER_CODE_ERROR.GENERIC] Execution of function %s failed.\n== Error ==\n" % full_name
    tail = "\nSQLSTATE: " + UDF_SQLSTATE
    clean = lambda value: base.CONTROL_CHARS.sub("", base.ABSOLUTE_PATH.sub("<caminho>", value.replace("\r", "")))  # noqa: E731 - remove absolute paths and control characters
    error_text = clean(str(error_text)).strip()
    stack = clean("\n== Stacktrace ==\n" + "\n".join(frames)) if frames else ""
    room = base.MAX_ERROR_MESSAGE - len(head) - len(tail)
    if len(error_text) + len(stack) > room:
        # The error and stack divide what is left of the header; the stack only goes over half if the error is short.
        keep = min(len(error_text), max(room // 2, room - len(stack)))
        if keep < len(error_text):
            error_text = error_text[:max(keep - 1, 0)].rstrip() + "…"
        stack = stack[:max(room - len(error_text), 0)]
    return head + error_text + stack + tail


def udf_frames(error, lines):
    """Stacktrack frames that are in the user's body (<udfbody>), with the code line as Python traceback shows. Nothing of the sandbox exits."""
    frames, trace = [], error.__traceback__
    while trace is not None:
        code = trace.tb_frame.f_code
        if code.co_filename == UDF_FILENAME:
            number = trace.tb_lineno
            text = lines[number - 1].strip() if 0 < number <= len(lines) else ""
            frames.append('  File "%s", line %d, in %s' % (UDF_FILENAME, number, code.co_name) + ("\n    " + text if text else ""))
        trace = trace.tb_next
    return frames


def udf_fail(full_name, kind, error_text, frames):
    if not UDF_FAILURE:
        UDF_FAILURE.append(udf_message(full_name, kind, error_text, frames))
    raise UdfFailure("UDF failed")


def describe_python_error(error):
    return "%s: %s" % (type(error).__name__, error)


def describe_conversion_error(error):
    """`pyarrow.lib.ArrowInvalid: <mensagem>` as the reference; Python native error only gets the class name."""
    module = type(error).__module__
    return "%s: %s" % (type(error).__name__ if module == "builtins" else module + "." + type(error).__name__, error)


def convert_return(pyarrow, target, value):
    """Return from body to declared type, such as reference (pyarrow): None gets null, "12" turns 12 in INT, 1.7 turns 1 (trunca); bool in whole, text
    that is not number and integer outside the range are conversion error."""
    if value is None:
        return None
    if pyarrow.types.is_integer(target) and isinstance(value, int) and not isinstance(value, bool):
        low, high = -(1 << (target.bit_width - 1)), (1 << (target.bit_width - 1)) - 1
        if not low <= value <= high:
            raise pyarrow.ArrowInvalid("Integer value %d not in range: %d to %d" % (value, low, high))
        return value
    if isinstance(value, str) and not pyarrow.types.is_string(target):
        return pyarrow.array([value], type=pyarrow.string()).cast(target)[0].as_py()
    return pyarrow.array([value], type=target)[0].as_py()


def wrap_row_udf(function, full_name, lines, returns, params):
    """Line-by-line call: NULL enters as None (null_handling="special"), TIMESTAMP enters with UTC spindle, the body error turns UDF_USER_CODE_ERROR.GENERIC and the return is
    converted to the declared type (UDF_USER_CODE_ERROR.RESULT_CONVERSION). Without pyarrow, the return follows as it came and the DuckDB converts."""
    try:
        import pyarrow  # noqa: PLC0415 - only available in the python-3.12-data runtime
        target = arrow_type(pyarrow, returns)
    except ImportError:
        pyarrow = target = None
    aware = [index for index, kind in enumerate(params) if kind == "TIMESTAMP"]

    def call(*values):
        if aware:
            values = [value.replace(tzinfo=datetime.timezone.utc) if index in aware and value is not None and value.tzinfo is None else value for index, value in enumerate(values)]
        try:
            result = function(*values)
        except Exception as error:  # noqa: BLE001 - any user function error fails the entire query
            udf_fail(full_name, "GENERIC", describe_python_error(error), udf_frames(error, lines))
        if pyarrow is None:
            return result
        try:
            return convert_return(pyarrow, target, result)
        except Exception as error:  # noqa: BLE001
            udf_fail(full_name, "RESULT_CONVERSION", describe_conversion_error(error), [])
    # DuckDB confers arity by signature: the registered function has exactly one parameter by SQL argument.
    names = ", ".join("a%d" % index for index in range(len(params)))
    scope = {"call": call}
    exec("def row(%s):\n    return call(%s)\n" % (names, names), scope)  # noqa: S102 - fixed template with generated names a0..a19
    return scope["row"]


def pandas_udf(handler, count, full_name="", lines=(), returns="VARCHAR"):
    """UDF in batch (PARAMETER STYLE PANDAS reference, DAT-110): the DuckDB delivers each lot as Arrow columns; HANDLER receives an iterator of
    pandas.Series (an argument) or Series tuples (various, in order of parameters) and returns a Series iterator of the same size as each batch. LACUNA: the
    reference delivers to the iterator multiple batches (the partition); here the iterator has a batch by call, because the DuckDB waits for the output of each
    vector before sending the next and a single function can have several calls in the query, in parallel (a shared generator would lose order)."""
    def call(*columns):
        import pyarrow  # noqa: PLC0415 - only available in the python-3.12-data runtime
        size = len(columns[0]) if columns else 0
        series = [column.to_pandas() for column in columns]
        batch = series[0] if count == 1 else tuple(series)
        try:
            produced = list(handler(iter([batch])))
        except Exception as error:  # noqa: BLE001
            udf_fail(full_name, "GENERIC", describe_python_error(error), udf_frames(error, lines))
        if len(produced) != 1 or len(produced[0]) != size:
            udf_fail(full_name, "GENERIC", "ValueError: The pandas UDF must return the same number of rows as the input.", [])
        try:
            return pyarrow.Array.from_pandas(produced[0], type=arrow_type(pyarrow, returns))
        except Exception as error:  # noqa: BLE001
            udf_fail(full_name, "RESULT_CONVERSION", describe_conversion_error(error), [])
    # DuckDB confers arity by signature: the registered function has exactly one parameter by SQL argument.
    names = ", ".join("a%d" % index for index in range(count))
    scope = {"call": call}
    exec("def batch(%s):\n    return call(%s)\n" % (names, names), scope)  # noqa: S102 - fixed template with generated names a0..a19
    return scope["batch"]


UDF_KEYS = frozenset({"name", "argNames", "params", "returns", "source"})
UDF_OPTIONAL_KEYS = frozenset({"style", "handler", "fullName"})


def register_udfs(duckdb, connection, udfs):
    """Register catalog Python functions as scalar DuckDB functions before locking the configuration.

    The server resolves the owner-published code at execution time and sends it in the job. It runs in the
    same sandbox with a read-only root filesystem, no network access and limits on memory, CPU and elapsed time.
    Row mode calls the function even for NULL, passing None and mapping a returned None back to NULL.
    Inputs follow their declared types (INT as int, DECIMAL as decimal.Decimal and TIMESTAMP in UTC).
    DuckDB converts the result to the declared return type. In batch mode (`style: pandas`, DAT-110), the
    handler receives pandas.Series batches and handles nulls itself. A function error fails the whole query
    with UDF_USER_CODE_ERROR. The message uses `fullName` to identify the function.
    """
    if not isinstance(udfs, list) or len(udfs) > MAX_UDFS:
        raise QueryRefused("Invalid Python functions in the query.", "other")
    for udf in udfs:
        if not isinstance(udf, dict) or not UDF_KEYS <= set(udf) or not set(udf) <= UDF_KEYS | UDF_OPTIONAL_KEYS:
            raise QueryRefused("Invalid Python function in the query.", "other")
        name, args, params, returns, source = udf["name"], udf["argNames"], udf["params"], udf["returns"], udf["source"]
        style, handler, full_name = udf.get("style", "row"), udf.get("handler"), udf.get("fullName", udf["name"])
        if (not isinstance(name, str) or not UDF_NAME.match(name) or not isinstance(args, list) or not isinstance(params, list) or len(args) != len(params) or len(args) > 20
                or not all(isinstance(a, str) and UDF_ARG.match(a) for a in args) or len(set(args)) != len(args)
                or not all(valid_udf_type(p) for p in params) or not valid_udf_type(returns) or not isinstance(source, str) or len(source) > MAX_UDF_SOURCE or "\x00" in source
                or not isinstance(full_name, str) or not (full_name == name or UDF_FULL_NAME.match(full_name))
                or style not in UDF_STYLES or (style == "pandas") != isinstance(handler, str) or (handler is not None and not UDF_ARG.match(handler)) or (style == "pandas" and not args)):
            raise QueryRefused("Invalid Python function in the query.", "other")
        namespace = {}
        if style == "pandas":
            # Batch body: module with HANDLER (and what else the owner defines), as in the `AS $$ ... $$` of the reference. Line 1 is that of `$$`: the first line of the body is 2.
            text = "\n" + source
            try:
                exec(compile(text, UDF_FILENAME, "exec"), {"__builtins__": __builtins__}, namespace)  # noqa: S102 - run the function owner’s code inside the sandbox
            except SyntaxError:
                raise QueryRefused("Syntax error in the body of a Python function.", "other")
            except Exception as error:  # noqa: BLE001 - the module raised an error during import
                udf_fail(full_name, "GENERIC", describe_python_error(error), udf_frames(error, text.splitlines()))
            function = namespace.get(handler)
            if not callable(function):
                raise QueryRefused("The HANDLER of the Python function is not defined in its body.", "other")
            connection.create_function(name, pandas_udf(function, len(args), full_name, text.splitlines(), returns), params, returns, type="arrow", null_handling="special")
            continue
        # Scale: `def main(...)` on line 1 and the body from the 2 (the `$$` line in reference).
        code = "def %s(%s):\n%s\n" % (UDF_MAIN, ", ".join(args), "\n".join("    " + line for line in (source.splitlines() or ["pass"])))
        try:
            exec(compile(code, UDF_FILENAME, "exec"), {"__builtins__": __builtins__}, namespace)  # noqa: S102 - run the function owner’s code inside the sandbox
        except SyntaxError:
            raise QueryRefused("Syntax error in the body of a Python function.", "other")
        connection.create_function(name, wrap_row_udf(namespace[UDF_MAIN], full_name, code.splitlines(), returns, params), params, returns, null_handling="special")


def run_query(job, limits, write_fd, out_dir, prepared=None):
    """FILHO body. Never returns: ends with os._exit and query code."""
    code = base.EXIT_USER
    try:
        base.apply_limits(limits)
        sys.stdout = sys.stderr  # nothing that the print interpreter may appear to be out of protocol
        sys.path.insert(0, LIBS_DIR)
        import duckdb  # noqa: PLC0415 - import only in the child to keep the supervisor lightweight
        connection = prepared if prepared is not None else open_connection(duckdb, limits)
        load_inputs(connection, job.get("inputs", {}), job.get("cleanRoom") is True)
        load_tables(connection, job.get("tables", []), sys.stdin.buffer, job.get("cleanRoom") is True)
        register_udfs(duckdb, connection, job.get("udfs", []))
        # Query profile (DAT-275, SQL-24): DuckDB measures each query operator without printing anything; connected before the lock, like the rest of the configuration.
        connection.execute("SET enable_profiling = 'no_output'")
        connection.execute("SET profiling_mode = 'standard'")
        # The configuration is locked after loading the entries and before the user SQL: it cannot reconnect anything.
        connection.execute("SET lock_configuration = true")
        result = execute_query(duckdb, connection, job, limits)
        payload = json.dumps({"v": 1, "ok": True, "result": result}, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
        # The profile goes out of "result" (the result remains the same with each execution) and only if it fits the output limit: without space, it follows only the result.
        profile = query_profile(connection, len(result["rows"]))
        if profile is not None:
            profiled = json.dumps({"v": 1, "ok": True, "result": result, "profile": profile}, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
            if len(profiled) <= limits["outputBytes"]:
                payload = profiled
        if len(payload) > limits["outputBytes"]:
            code = base.EXIT_OUTPUT
        else:
            view = memoryview(payload)
            while len(view):
                view = view[os.write(write_fd, view):]
            code = base.EXIT_OK
    except ResultTooLarge:
        code = base.EXIT_OUTPUT
    except MemoryError:
        code = base.EXIT_MEMORY
    except BaseException as error:  # noqa: BLE001 - handle failures as query errors
        # Write only the exception class to stderr, which the dispatcher discards. The supervisor revalidates the sanitized error from describe_error on the result pipe.
        name = type(error).__name__
        sys.stderr.write(name + "\n")
        code = base.EXIT_MEMORY if name == "OutOfMemoryException" else base.EXIT_USER
        if code == base.EXIT_USER:
            try:
                kind, message = describe_error(error)
                os.write(write_fd, json.dumps({"v": 1, "ok": False, "error": {"class": kind, "message": message}}, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
            except BaseException:  # noqa: BLE001 - the dispatcher falls back to a generic error if no reason is available
                pass
    finally:
        os._exit(code)


def prepare_query(settings):
    sys.path.insert(0, LIBS_DIR)
    import duckdb
    connection = open_connection(duckdb, settings)
    return lambda job, limits, fd, directory: run_query(job, limits, fd, directory, connection)


def main():
    sys.path.insert(0, LIBS_DIR)
    if importlib.util.find_spec("duckdb") is None:
        return base.EXIT_JOB  # unmounted library: our fault (infrastructure), not the query
    base.MAX_STDIN = MAX_JOB_BYTES
    return base.main(run_query, report_errors=True, prepare=prepare_query)


if __name__ == "__main__":
    sys.exit(main())
