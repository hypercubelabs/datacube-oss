"""Datacube file connector (DAT-38): validates and loads CSV, TSV, JSON, Parquet, Excel (.xlsx), text, XML and Avro DENTRO of python-sandbox.

This file is the body of the two definitions published by the intake service (`validate` and `load`). Standard library only. Runs the `python-sandbox`
engine worker (without network, memory, CPU and time limited), which offers three functions beyond language: `read_file(nome)` (the bytes
that the dispatcher read from staging and checked by SHA-256), `write_parquet(dataset, colunas, linhas)` and `read_dataset`. The file is
DADO HOSTIL: nothing here trusts size, encoding, quotes, separator or header; any defect becomes quarantined from the line or file refusal, never an
exception that drops the worker (unexpected exception is function failure, deterministic, and the worker remains

standing). Two steps, the same analysis (`analyze`), the
  same digest: validate -> JSON report (counts, change of schema, quarantine with written sample, digest of accepted lines). load -> repeats
  the analysis, confers that the digest of the accepted lines is what has been validated and records the Parquet of the declared

dataset. Parameters (all text TypedValue): `config` (connector JSON: format, encoding, separator, decimal, thousand, date, expected columns and key),
`file_sha256` (only CSV: hash of the bytes delivered), and in `load`, `dataset` (output dataset id) and `expected_digest`.

Excel (.xlsx) arrives as the submitted file and is read here with the default library (zipfile + ElementTree): a tab turns the table (`sheet` in the configuration,
or the first), the first line is not empty and each cell turns the text that a cell of CSV would have (number with point, date AAAA-MM-DD, boolean
true/false), for inference and conversion are the same as the CSV. Text

(.txt): Each non-empty line is a record with a `value` column, such as Databricks text format. XML: the elements that repeat themselves just below
the root are the records (the first one's label, like Databricks rowTag); attribute turns column `_nome` and simple son turns column with his name;
repeated son or children is refusal of the line (as the nested object of JSON). Avro: the object container (Obj 1) with registration and compression
scheme null, deflate, snappy, bzip2, xz or zstandard; each field turns column (date, date and time and decimal by logical types; list, map and nested record as JSON text).
TSV is the CSV with tab. Parquet arrives

already standardized by the dispatcher (adapter with PyArrow, outside the sandbox): NDJSON with a header line `{"columns": [...]}` and one row
per record, each an array of TypedValue. Writing: The

quarantine sample only brings DECLARADAS columns in the connector (extra column of the file never enters), and column marked as sensitive exits as
`***`. Anyone who reads the receipt still passes the dataset reading policy on the server.
"""
import base64
import csv
import datetime
import decimal
import hashlib
import io
import json
import re
import bz2
import lzma
import struct
import unicodedata
import zipfile
import zlib
from xml.etree import ElementTree

ENCODINGS = {"utf-8": "utf-8-sig", "iso-8859-1": "latin-1", "windows-1252": "cp1252"}
SEPARATORS = (",", ";", "\t", "|")
DATE_FORMATS = ("yyyy-mm-dd", "dd/mm/yyyy", "dd-mm-yyyy", "yyyy/mm/dd", "mm/dd/yyyy")
COLUMN_TYPES = ("string", "integer", "decimal", "boolean", "date", "timestamp", "binary")

# Hard limits (the configuration can only ask for less). Dispatcher already limits the entire file; these protect the worker's memory and report.
MAX_FILE_BYTES = 16 << 20
HARD_MAX_ROWS = 200_000
HARD_MAX_LINE_CHARS = 1 << 20
MAX_COLUMNS = 200
MAX_SAMPLE_ROWS = 200
SAMPLE_VALUE_CHARS = 120
MAX_REASONS = 20
INFER_VALUES = 20_000
MAJORITY = 0.8
OUTPUT_RESERVE = 2048  # the JSON load result and the file frames slack in the default output
MIN_YEAR = 1000
MAX_INT64 = (1 << 63) - 1

TRUE_WORDS = frozenset(("true", "t", "sim", "s", "verdadeiro", "yes", "y"))
FALSE_WORDS = frozenset(("false", "f", "nao", "não", "n", "falso", "no"))
EPOCH_UTC = datetime.timezone.utc

csv.field_size_limit(HARD_MAX_LINE_CHARS)
decimal.getcontext().prec = 60  # Parquet brings up to 38 digits; the default context (28) would make quantize() launch


class Fatal(Exception):
    """The entire file is rejected (nothing is published): the code goes in the report."""

    def __init__(self, code):
        super().__init__(code)
        self.code = code


# -----
# Configuration
# ---------------------------------------------------------------------------------------------------------------------------------------------

class Config:
    """Connector configuration, validated again here (came from server, but the body is from connector and the file is hostile)."""

    def __init__(self, raw):
        if not isinstance(raw, dict):
            raise ValueError("config")
        self.format = raw.get("format")
        if self.format not in ("csv", "json", "parquet", "xlsx", "text", "xml", "avro"):
            raise ValueError("formato")
        self.sheet = raw.get("sheet")
        if self.sheet is not None and (self.format != "xlsx" or not isinstance(self.sheet, str) or not 1 <= len(self.sheet) <= 31):
            raise ValueError("aba")
        self.encoding = raw.get("encoding", "utf-8")
        self.separator = raw.get("separator", ",")
        self.decimal = raw.get("decimalSeparator", ".")
        self.thousands = raw.get("thousandsSeparator", "")
        self.date_format = raw.get("dateFormat", "yyyy-mm-dd")
        self.multiline = bool(raw.get("multilineFields", False))
        if self.encoding not in ENCODINGS or self.separator not in SEPARATORS or self.decimal not in (".", ",") or self.thousands not in ("", ".", ",") \
                or self.date_format not in DATE_FORMATS or self.thousands == self.decimal:
            raise ValueError("CSV parameters")
        if self.separator == self.decimal and self.format == "csv":
            raise ValueError("separator equal to decimal")
        if self.format in ("xlsx", "xml", "avro") and (self.decimal, self.thousands, self.date_format) != (".", "", "yyyy-mm-dd"):
            raise ValueError("Excel, XML or Avro parameters")
        limits = raw.get("limits") or {}
        self.max_rows = min(int(limits.get("maxRows", 100_000)), HARD_MAX_ROWS)
        self.max_line = min(int(limits.get("maxLineChars", 65_536)), HARD_MAX_LINE_CHARS)
        self.sample = min(int(limits.get("quarantineSample", 50)), MAX_SAMPLE_ROWS)
        # Cargo run exit limit: Parquet that would come out of accepted lines needs to fit (validation refuse before load fails).
        self.max_output = int(limits["maxOutputBytes"]) if limits.get("maxOutputBytes") else None
        if self.max_rows < 1 or self.max_line < 16 or self.sample < 0:
            raise ValueError("limites")
        rules = raw.get("columns")
        if not isinstance(rules, list) or not 1 <= len(rules) <= MAX_COLUMNS:
            raise ValueError("colunas")
        self.rules = [Rule(item) for item in rules]
        names = [rule.name for rule in self.rules]
        if len(set(names)) != len(names):
            raise ValueError("colunas repetidas")
        self.key = list(raw.get("dedupeKeys") or [])
        # No key is valid (like creating table in Databricks): nothing is deduplicated by key; only the repeated file (digest) is barred by ingestion.
        if any(name not in names for name in self.key) or len(set(self.key)) != len(self.key):
            raise ValueError("key")
        for rule in self.rules:
            if rule.name in self.key and rule.nullable:
                raise ValueError("unwrapable key column")
        grouping = "(?:" + re.escape(self.thousands) + "[0-9]{3})+" if self.thousands else ""
        whole = "(?:[0-9]+|[0-9]{1,3}" + grouping + ")" if self.thousands else "[0-9]+"
        fraction = "(?:" + re.escape(self.decimal) + "[0-9]+)?"
        self.integer_re = re.compile("^[+-]?" + whole + "$")
        self.decimal_re = re.compile("^[+-]?" + whole + fraction + "$")
        self.date_re, self.date_order = date_pattern(self.date_format)


class Rule:
    """Expected column: the dataset logical column plus the name in the header, sensitivity and domain."""

    def __init__(self, raw):
        column = raw.get("column") if isinstance(raw, dict) else None
        if not isinstance(column, dict) or column.get("type") not in COLUMN_TYPES or not isinstance(column.get("name"), str):
            raise ValueError("coluna")
        self.name = column["name"]
        self.type = column["type"]
        self.nullable = bool(column.get("nullable"))
        self.precision = column.get("precision")
        self.scale = column.get("scale")
        if self.type == "decimal" and not (isinstance(self.precision, int) and isinstance(self.scale, int) and 1 <= self.precision <= 18 and 0 <= self.scale <= self.precision):
            raise ValueError("decimal")
        self.source = raw.get("source") or self.name
        self.sensitive = bool(raw.get("sensitive", False))
        self.pattern = re.compile(raw["pattern"], re.ASCII) if raw.get("pattern") else None  # ASCII: Character classes are valid as in JavaScript with which the server confers the default
        self.allowed = frozenset(raw["allowed"]) if raw.get("allowed") else None
        self.min = decimal.Decimal(raw["min"]) if raw.get("min") is not None else None
        self.max = decimal.Decimal(raw["max"]) if raw.get("max") is not None else None
        self.exclusive_min = decimal.Decimal(raw["exclusiveMin"]) if raw.get("exclusiveMin") is not None else None

    def logical(self):
        return logical_column(self.name, self.type, self.nullable, self.precision, self.scale)


def logical_column(name, kind, nullable, precision=None, scale=None):
    column = {"name": name, "type": kind, "nullable": bool(nullable)}
    if kind == "decimal":
        column["precision"] = precision
        column["scale"] = scale
    if kind == "timestamp":
        column["timezone"] = "UTC"
    return column


def date_pattern(fmt):
    """Regular expression and order (a, m, d) of a format like `dd/mm/yyyy`."""
    out, order = "", []
    for part in re.split("(yyyy|mm|dd)", fmt):
        if part == "yyyy":
            out += "([0-9]{4})"
            order.append("y")
        elif part == "mm":
            out += "([0-9]{2})"
            order.append("m")
        elif part == "dd":
            out += "([0-9]{2})"
            order.append("d")
        else:
            out += re.escape(part)
    return re.compile("^" + out + "$"), order


def column_id(text):
    """File column name -> Contract identifier (ASCII, no spaces), or None."""
    ascii_text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    cleaned = re.sub(r"[^A-Za-z0-9_.:-]+", "_", ascii_text).strip("_.:-")[:128]
    return cleaned or None


# --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
# Conversion of values
# ---------------------------------------------------------------------------------------------------------------------------------------------

def parse_date(cfg, text):
    match = cfg.date_re.match(text)
    if not match:
        return None
    parts = dict(zip(cfg.date_order, match.groups()))
    year, month, day = int(parts["y"]), int(parts["m"]), int(parts["d"])
    if year < MIN_YEAR:
        return None
    try:
        return datetime.date(year, month, day)
    except ValueError:
        return None


TIME_RE = re.compile(r"^([01][0-9]|2[0-3]):([0-5][0-9])(?::([0-5][0-9])(?:\.([0-9]{1,6}))?)?(Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])?$")


def parse_timestamp(cfg, text):
    pieces = re.split("[T ]", text, maxsplit=1)
    day = parse_date(cfg, pieces[0])
    if day is None:
        return None
    if len(pieces) == 1:
        return datetime.datetime(day.year, day.month, day.day, tzinfo=EPOCH_UTC)
    match = TIME_RE.match(pieces[1])
    if not match:
        return None
    hour, minute, second, fraction, zone = match.groups()
    micro = int((fraction or "0").ljust(6, "0"))
    value = datetime.datetime(day.year, day.month, day.day, int(hour), int(minute), int(second or 0), micro, tzinfo=EPOCH_UTC)
    if zone and zone != "Z":
        sign = 1 if zone[0] == "+" else -1
        offset = datetime.timedelta(hours=int(zone[1:3]), minutes=int(zone[4:6]))
        value = value - sign * offset
    return value


def normalize_decimal(cfg, text):
    """Numerical text in the format configured (thousand and decimal) -> text with decimal point, or None."""
    if not cfg.decimal_re.match(text):
        return None
    plain = text.replace(cfg.thousands, "") if cfg.thousands else text
    return plain.replace(cfg.decimal, ".") if cfg.decimal != "." else plain


def convert_text(cfg, rule, text):
    """Text of a CSV cell (no spaces at the tips and not empty) -> (Python value, None) or (None, quarantine code)."""
    kind = rule.type
    if kind == "string":
        return text, None
    if kind == "integer":
        if not cfg.integer_re.match(text):
            return None, "valor_invalido"
        value = int(text.replace(cfg.thousands, "") if cfg.thousands else text)
        return (value, None) if -MAX_INT64 - 1 <= value <= MAX_INT64 else (None, "valor_invalido")
    if kind == "decimal":
        plain = normalize_decimal(cfg, text)
        if plain is None:
            return None, "valor_invalido"
        return quantize(rule, decimal.Decimal(plain))
    if kind == "boolean":
        word = text.lower()
        if word in TRUE_WORDS or word == "1":
            return True, None
        if word in FALSE_WORDS or word == "0":
            return False, None
        return None, "valor_invalido"
    if kind == "date":
        value = parse_date(cfg, text)
        return (value, None) if value else (None, "data_invalida")
    if kind == "timestamp":
        value = parse_timestamp(cfg, text)
        return (value, None) if value else (None, "data_invalida")
    return None, "valor_invalido"  # Binary doesn't come from CSV


def quantize(rule, value):
    """Decimal within the precision and scale of the column, or valor_invalido. Never round: more houses than the scale is invalid."""
    if not value.is_finite():
        return None, "valor_invalido"
    scale = rule.scale if rule.scale is not None else 0
    try:
        fixed = value.quantize(decimal.Decimal(1).scaleb(-scale))
    except decimal.InvalidOperation:
        return None, "valor_invalido"
    if fixed != value:
        return None, "valor_invalido"  # more houses than the scale (or absurd exponent): never round
    digits = len(fixed.as_tuple().digits)
    if digits > (rule.precision or 18):
        return None, "valor_invalido"
    return fixed, None


def convert_typed(rule, value):
    """Value of a Parquet cell (already typed) -> (value, None) or (None, code)."""
    kind = rule.type
    if kind == "string":
        return (value, None) if isinstance(value, str) else (str(value), None)
    if kind == "integer":
        return (value, None) if isinstance(value, int) and not isinstance(value, bool) else (None, "valor_invalido")
    if kind == "decimal":
        if isinstance(value, bool) or not isinstance(value, (int, decimal.Decimal)):
            return None, "valor_invalido"
        return quantize(rule, decimal.Decimal(value))
    if kind == "boolean":
        return (value, None) if isinstance(value, bool) else (None, "valor_invalido")
    if kind == "date":
        return (value, None) if isinstance(value, datetime.date) and not isinstance(value, datetime.datetime) else (None, "data_invalida")
    if kind == "timestamp":
        return (value, None) if isinstance(value, datetime.datetime) and value.tzinfo is not None else (None, "data_invalida")
    if kind == "binary":
        return (value, None) if isinstance(value, (bytes, bytearray)) else (None, "valor_invalido")
    return None, "valor_invalido"


def check_domain(rule, value, text):
    """Column domain rules (default, list, limits). `text` is the original text of the cell when there is."""
    if rule.allowed is not None and (text if text is not None else str(value)) not in rule.allowed:
        return "valor_fora_do_dominio"
    if rule.pattern is not None and not rule.pattern.fullmatch(text if text is not None else str(value)):
        return "formato_invalido"
    if rule.type in ("integer", "decimal") and (rule.min is not None or rule.max is not None or rule.exclusive_min is not None):
        number = decimal.Decimal(value)
        if rule.exclusive_min is not None and not number > rule.exclusive_min:
            return "valor_fora_do_dominio"
        if rule.min is not None and number < rule.min:
            return "valor_fora_do_dominio"
        if rule.max is not None and number > rule.max:
            return "valor_fora_do_dominio"
    return None


# ----- Reading the
# file
# ---------------------------------------------------------------------------------------------------------------------------------------------

class Table:
    """File contents before schema validation, including the header and records of the form (row, cells | None, early rejection code | None)."""

    def __init__(self, header, records, observed=None):
        self.header = header
        self.records = records
        # Parquet: type and scale of each column of the header, as the adapter saw them. CSV: None (the type is inferred from values).
        self.observed = observed


def parse_csv(cfg, data):
    if len(data) > MAX_FILE_BYTES:
        raise Fatal("arquivo_invalido")
    try:
        text = data.decode(ENCODINGS[cfg.encoding])
    except UnicodeDecodeError:
        raise Fatal("codificacao_invalida") from None
    if "\x00" in text:
        raise Fatal("arquivo_invalido")
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    lines = [line[:-1] if line.endswith("\r") else line for line in lines]
    numbered = [(number, line) for number, line in enumerate(lines, start=1) if line.strip() != ""]
    if not numbered:
        raise Fatal("arquivo_invalido")
    _, header_line = numbered[0]
    if len(header_line) > cfg.max_line:
        raise Fatal("cabecalho_invalido")
    try:
        header = next(csv.reader([header_line], delimiter=cfg.separator, quotechar='"', strict=True))
    except (csv.Error, StopIteration):
        raise Fatal("cabecalho_invalido") from None
    header = [cell.strip() for cell in header]
    body = numbered[1:]
    if len(body) > cfg.max_rows:
        raise Fatal("linhas_demais")
    records = []
    if cfg.multiline:
        records = read_multiline(cfg, body)
    else:
        for number, line in body:
            if len(line) > cfg.max_line:
                records.append((number, None, "linha_grande_demais"))
                continue
            try:
                cells = next(csv.reader([line], delimiter=cfg.separator, quotechar='"', strict=True))
            except (csv.Error, StopIteration):
                records.append((number, None, "aspas_invalidas"))
                continue
            records.append((number, cells, None))
    return Table(header, records)


def reject_constant(_):
    raise ValueError("constante")


def json_cell(value):
    """JSON value -> text as if it were in a CSV cell (type inference and conversion are the same). Object and nested list are not cells."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, decimal.Decimal):
        return format(value, "f")
    if isinstance(value, str):
        return value
    raise ValueError("aninhado")


def parse_json(cfg, data):
    """JSON Lines (one object per line) or a JSON array of objects -> Table of text cells. Absent key is empty; nested value is line refusal."""
    if len(data) > MAX_FILE_BYTES:
        raise Fatal("arquivo_invalido")
    try:
        text = data.decode(ENCODINGS[cfg.encoding])
    except UnicodeDecodeError:
        raise Fatal("codificacao_invalida") from None
    if "\x00" in text:
        raise Fatal("arquivo_invalido")
    loads = lambda chunk: json.loads(chunk, parse_float=decimal.Decimal, parse_constant=reject_constant)
    items = []
    if text.lstrip().startswith("["):
        try:
            whole = loads(text)
        except (ValueError, RecursionError):
            raise Fatal("arquivo_invalido") from None
        if not isinstance(whole, list) or not whole:
            raise Fatal("arquivo_invalido")
        if len(whole) > cfg.max_rows:
            raise Fatal("linhas_demais")
        items = [(number, item, None) for number, item in enumerate(whole, start=1)]
    else:
        lines = [line[:-1] if line.endswith("\r") else line for line in text.split("\n")]
        numbered = [(number, line) for number, line in enumerate(lines, start=1) if line.strip() != ""]
        if not numbered:
            raise Fatal("arquivo_invalido")
        if len(numbered) > cfg.max_rows:
            raise Fatal("linhas_demais")
        for number, line in numbered:
            if len(line) > cfg.max_line:
                items.append((number, None, "linha_grande_demais"))
                continue
            try:
                items.append((number, loads(line), None))
            except (ValueError, RecursionError):
                items.append((number, None, "formato_invalido"))
    header, seen = [], set()
    for _, item, early in items:
        if early is None and isinstance(item, dict):
            for name in item:
                if name not in seen:
                    seen.add(name)
                    header.append(name)
                    if len(header) > MAX_COLUMNS:
                        raise Fatal("cabecalho_invalido")
    if not header:
        raise Fatal("cabecalho_invalido")
    records = []
    for number, item, early in items:
        if early is not None:
            records.append((number, None, early))
            continue
        try:
            if not isinstance(item, dict):
                raise ValueError("objeto")
            records.append((number, [json_cell(item.get(name)) for name in header], None))
        except (ValueError, TypeError):
            records.append((number, None, "formato_invalido"))
    return Table([name.strip() for name in header], records)


def read_multiline(cfg, body):
    """Fields in quotation marks can occupy several lines. Registration larger than the limit, or quotes that do not close, becomes a quarantine line."""
    records = []
    pending, start = [], None
    for number, line in body:
        if start is None:
            start = number
        pending.append(line)
        joined = "\n".join(pending)
        if len(joined) > cfg.max_line:
            records.append((start, None, "linha_grande_demais"))
            pending, start = [], None
            continue
        if joined.count('"') % 2 == 1:
            continue  # quotes open: the record continues on the next line
        try:
            cells = next(csv.reader([joined], delimiter=cfg.separator, quotechar='"', strict=True))
            records.append((start, cells, None))
        except (csv.Error, StopIteration):
            records.append((start, None, "aspas_invalidas"))
        pending, start = [], None
    if pending:
        records.append((start, None, "aspas_invalidas"))
    return records


def parse_parquet_rows(cfg, data):
    """Compact NDJSON adapter (head with columns and one row per record, JSON values in column order) -> Table with already typed cells. Whole,

    decimal, date and instant arrive as text (without losing accuracy); boolean as boolean; binary at base64; empty as null.
    """
    lines = data.split(b"\n")
    if lines and lines[-1] == b"":
        lines.pop()
    if not lines:
        raise Fatal("arquivo_invalido")
    try:
        header = json.loads(lines[0])["columns"]
        names = [column["name"] for column in header]
        kinds = [column["type"] for column in header]
        observed = {column["name"]: column for column in header}
    except (ValueError, KeyError, TypeError):
        raise Fatal("arquivo_invalido") from None
    if not 1 <= len(names) <= MAX_COLUMNS or any(kind not in COLUMN_TYPES for kind in kinds):
        raise Fatal("cabecalho_invalido")
    if len(lines) - 1 > cfg.max_rows:
        raise Fatal("linhas_demais")
    records = []
    for number, raw in enumerate(lines[1:], start=1):
        try:
            values = json.loads(raw)
            if not isinstance(values, list) or len(values) != len(kinds):
                raise ValueError("largura")
            cells = [compact_cell(kind, value) for kind, value in zip(kinds, values)]
        except (ValueError, KeyError, TypeError, decimal.InvalidOperation):
            records.append((number, None, "formato_invalido"))
            continue
        records.append((number, cells, None))
    return Table(names, records, observed)


def compact_cell(kind, value):
    if value is None:
        return None
    if kind == "string":
        if not isinstance(value, str):
            raise ValueError("texto")
        return value
    if kind == "integer":
        return int(value)
    if kind == "decimal":
        return decimal.Decimal(value)
    if kind == "boolean":
        if not isinstance(value, bool):
            raise ValueError("booleano")
        return value
    if kind == "date":
        return datetime.date.fromisoformat(value)
    if kind == "timestamp":
        return datetime.datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(EPOCH_UTC)
    if kind == "binary":
        return bytes(base64.b64decode(value, validate=True))
    raise ValueError("tipo")


# Excel (.xlsx): read only values. Formula is worth the last recorded result; macro, graph, image and formatting are ignored.
XLSX_MAX_PARTS = 10_000
XLSX_MAX_PART_BYTES = 192 << 20      # uncompressed: the tab is read in flow; the rest (folder, styles, texts) is small and read whole
XLSX_MAX_META_BYTES = 32 << 20
XLSX_MAX_RATIO = 200                  # descompactado/compactado above that is compression pump, not spreadsheet
XLSX_MAX_COLUMN = 16_384              # XFD, the last column of Excel
XLSX_DATE_FORMATS = frozenset(range(14, 18)) | {22} | frozenset(range(27, 37)) | frozenset(range(50, 59))
XLSX_TIME_FORMATS = frozenset(range(18, 22)) | frozenset(range(45, 48))
XLSX_CELL_RE = re.compile(r"^([A-Z]{1,3})([0-9]{1,7})$")


def local(tag):
    """Name without namespace (OOXML "transitional" and "strict" use different namesspaces for the same elements)."""
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def xlsx_part(archive, name, limit):
    """Bytes of a part of the package, with size limit and compression rate; DOCTYPE/ENTITY (expansion of entities) rejects the file."""
    try:
        info = archive.getinfo(name)
    except KeyError:
        return None
    if info.file_size > limit or info.file_size > max(info.compress_size, 1) * XLSX_MAX_RATIO + 65_536:
        raise Fatal("arquivo_invalido")
    with archive.open(info) as handle:
        data = handle.read(limit + 1)
    if len(data) > limit:
        raise Fatal("arquivo_invalido")
    check_prolog(data[:65_536])
    return data


def check_prolog(head):
    """Before the root element there can be neither DOCTYPE nor ENTITY: the actual spreadsheet does not declare entities."""
    upper = head.upper()
    if b"<!DOCTYPE" in upper or b"<!ENTITY" in upper:
        raise Fatal("arquivo_invalido")


def xlsx_xml(data):
    try:
        return ElementTree.fromstring(data)
    except ElementTree.ParseError:
        raise Fatal("arquivo_invalido") from None


def xlsx_text(node):
    """Text of a <si> or <is>: the direct <t> and those of rich parts (<r>), without phonetic reading (<rPh>)."""
    pieces = []
    for child in node:
        name = local(child.tag)
        if name == "t":
            pieces.append(child.text or "")
        elif name == "r":
            pieces.extend(grand.text or "" for grand in child if local(grand.tag) == "t")
    return "".join(pieces)


def xlsx_is_date_code(code):
    """Custom number format showing date (day, month or year), discounting text between quotation marks, brackets and escaped characters."""
    plain = re.sub(r'"[^"]*"|\[[^\]]*\]|\\.|_.|\*.', "", code or "").lower()
    return bool(re.search(r"[dy]", plain)) or ("m" in plain and not re.search(r"[hs]", plain))


def xlsx_is_time_code(code):
    plain = re.sub(r'"[^"]*"|\[[^\]]*\]|\\.|_.|\*.', "", code or "").lower()
    return bool(re.search(r"[hs]", plain))


def xlsx_styles(data):
    """For each cell style (cellXfs index): 'date', 'datetime', 'time' or 'None' (common number)."""
    if data is None:
        return []
    root = xlsx_xml(data)
    custom = {}
    for node in root.iter():
        if local(node.tag) == "numFmt":
            try:
                custom[int(node.get("numFmtId", ""))] = node.get("formatCode", "")
            except ValueError:
                continue
    kinds = []
    for group in root:
        if local(group.tag) != "cellXfs":
            continue
        for xf in group:
            if local(xf.tag) != "xf":
                continue
            try:
                fmt = int(xf.get("numFmtId", "0"))
            except ValueError:
                fmt = 0
            code = custom.get(fmt)
            if fmt in XLSX_TIME_FORMATS:
                kinds.append("time")
            elif fmt == 22:
                kinds.append("datetime")
            elif fmt in XLSX_DATE_FORMATS:
                kinds.append("date")
            elif code is not None and xlsx_is_date_code(code):
                kinds.append("datetime" if xlsx_is_time_code(code) else "date")
            elif code is not None and xlsx_is_time_code(code) and "0" not in code and "#" not in code:
                kinds.append("time")
            else:
                kinds.append(None)
    return kinds


def xlsx_number(text):
    """Number recorded in the cell -> decimal text with point, without exponent, with the 15 significant digits that Excel saves and shows."""
    try:
        value = decimal.Decimal(text.strip())
    except decimal.InvalidOperation:
        raise ValueError("number") from None
    if not value.is_finite():
        raise ValueError("number")
    if len(value.as_tuple().digits) > 15:
        value = decimal.Decimal(format(float(value), ".15g"))
    if value == 0:
        return "0"
    return format(value.normalize(), "f")


def xlsx_serial(text, epoch1904, kind):
    """Excel date serial number -> 'AAAA-MM-DD', 'AAAA-MM-DDTHH:MM:SS' or 'HH:MM:SS' (time alone). Outside the calendar: the number as it is."""
    serial = decimal.Decimal(text.strip())
    if not serial.is_finite() or serial < 0 or serial >= 2_958_466:
        return xlsx_number(text)
    days = int(serial)
    seconds = int(((serial - days) * 86_400).to_integral_value(rounding=decimal.ROUND_HALF_EVEN))
    if seconds >= 86_400:
        days, seconds = days + 1, seconds - 86_400
    clock = "%02d:%02d:%02d" % (seconds // 3600, seconds // 60 % 60, seconds % 60)
    if kind == "time" and days == 0:
        return clock
    if epoch1904:
        day = datetime.date(1904, 1, 1) + datetime.timedelta(days=days)
    elif days == 60 or days == 0:
        return xlsx_number(text)  # 29/02/1900 does not exist (heritance of Lotus 1-2-3) and day 0 is 00/01/1900
    else:
        day = datetime.date(1899, 12, 31 if days < 60 else 30) + datetime.timedelta(days=days)
    if kind == "date" and seconds == 0:
        return day.isoformat()
    return day.isoformat() + "T" + clock


def xlsx_column(ref):
    match = XLSX_CELL_RE.match(ref or "")
    if not match:
        return None
    index = 0
    for char in match.group(1):
        index = index * 26 + (ord(char) - 64)
    return index - 1 if index <= XLSX_MAX_COLUMN else None


def xlsx_sheet_path(archive, cfg):
    """Path to the tab requested (or the first) and if the folder uses the 1904 calendar. Tab that there is no refusal of the file."""
    workbook = xlsx_part(archive, "xl/workbook.xml", XLSX_MAX_META_BYTES)
    rels = xlsx_part(archive, "xl/_rels/workbook.xml.rels", XLSX_MAX_META_BYTES)
    if workbook is None or rels is None:
        raise Fatal("arquivo_invalido")
    book = xlsx_xml(workbook)
    epoch1904 = any(local(node.tag) == "workbookPr" and node.get("date1904") in ("1", "true") for node in book)
    sheets = []
    for node in book.iter():
        if local(node.tag) == "sheet":
            rid = next((value for key, value in node.attrib.items() if local(key) == "id"), None)
            sheets.append((node.get("name", ""), rid))
    targets = {}
    for node in xlsx_xml(rels).iter():
        if local(node.tag) == "Relationship":
            targets[node.get("Id")] = node.get("Target", "")
    chosen = sheets[0] if sheets and cfg.sheet is None else next((item for item in sheets if item[0] == cfg.sheet), None)
    if chosen is None or chosen[1] not in targets:
        raise Fatal("arquivo_invalido")
    target = targets[chosen[1]].replace("\\", "/")
    path = target.lstrip("/") if target.startswith("/") else "xl/" + target
    parts = []
    for piece in path.split("/"):
        if piece == "..":
            if parts:
                parts.pop()
        elif piece not in ("", "."):
            parts.append(piece)
    return "/".join(parts), epoch1904


def parse_xlsx(cfg, data):
    """A tab of the spreadsheet -> Text cell table, such as CSV. The record line is the line number in Excel (what the person sees in the spreadsheet)."""
    if len(data) > MAX_FILE_BYTES:
        raise Fatal("arquivo_invalido")
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        if len(archive.infolist()) > XLSX_MAX_PARTS:
            raise Fatal("arquivo_invalido")
        path, epoch1904 = xlsx_sheet_path(archive, cfg)
        shared_data = xlsx_part(archive, "xl/sharedStrings.xml", XLSX_MAX_META_BYTES)
        shared = [xlsx_text(item) for item in xlsx_xml(shared_data) if local(item.tag) == "si"] if shared_data is not None else []
        styles = xlsx_styles(xlsx_part(archive, "xl/styles.xml", XLSX_MAX_META_BYTES))
        try:
            info = archive.getinfo(path)
        except KeyError:
            raise Fatal("arquivo_invalido") from None
        if info.file_size > XLSX_MAX_PART_BYTES or info.file_size > max(info.compress_size, 1) * XLSX_MAX_RATIO + 65_536:
            raise Fatal("arquivo_invalido")
        with archive.open(info) as handle:
            check_prolog(handle.read(65_536))
        rows = []
        with archive.open(info) as handle:
            next_row = 0
            for _, node in ElementTree.iterparse(handle, events=("end",)):
                if local(node.tag) != "row":
                    continue
                try:
                    number = int(node.get("r") or next_row + 1)
                except ValueError:
                    raise Fatal("arquivo_invalido") from None
                next_row = number
                cells, column = {}, -1
                for cell in node:
                    if local(cell.tag) != "c":
                        continue
                    found = xlsx_column(cell.get("r")) if cell.get("r") else column + 1
                    if found is None:
                        raise Fatal("arquivo_invalido")
                    column = found
                    text = xlsx_cell(cell, shared, styles, epoch1904)
                    if text != "":
                        cells[column] = text
                node.clear()
                if cells:
                    rows.append((number, cells))
                    if len(rows) > cfg.max_rows + 1:
                        raise Fatal("linhas_demais")
    except (zipfile.BadZipFile, zipfile.LargeZipFile, ElementTree.ParseError, EOFError, OSError, NotImplementedError, RuntimeError):
        raise Fatal("arquivo_invalido") from None
    if not rows:
        raise Fatal("arquivo_invalido")
    # The table starts in the first full column of the header (sheet starting in B, C...). Cell with value outside the columns of the header leaves the
    # line with different width, and validation quarantines it without sample, such as the CSV row with extra column.
    _, first = rows[0]
    start, end = min(first), max(first) + 1
    if end - start > MAX_COLUMNS:
        raise Fatal("cabecalho_invalido")
    header = [first.get(index, "").strip() for index in range(start, end)]
    records = []
    for number, cells in rows[1:]:
        if min(cells) < start:
            records.append((number, None, "formato_invalido"))
            continue
        records.append((number, [cells.get(index, "") for index in range(start, max(end, max(cells) + 1))], None))
    return Table(header, records)


def xlsx_cell(cell, shared, styles, epoch1904):
    """A cell -> the text she would have in a CSV. Error (#N/A, #DIV/0!...) and empty cell turned empty."""
    kind = cell.get("t", "n")
    value = next((child for child in cell if local(child.tag) == "v"), None)
    raw = value.text if value is not None and value.text is not None else None
    if kind == "inlineStr":
        inline = next((child for child in cell if local(child.tag) == "is"), None)
        return xlsx_text(inline) if inline is not None else ""
    if raw is None or kind == "e":
        return ""
    if kind == "s":
        try:
            return shared[int(raw)]
        except (ValueError, IndexError):
            raise Fatal("arquivo_invalido") from None
    if kind == "str":
        return raw
    if kind == "b":
        return "true" if raw.strip() in ("1", "true") else "false"
    if kind == "d":
        return raw.strip()  # date ISO 8601 recorded as text (rare; Excel records serial number)
    try:
        style = int(cell.get("s", "0"))
    except ValueError:
        style = 0
    date_kind = styles[style] if 0 <= style < len(styles) else None
    try:
        return xlsx_serial(raw, epoch1904, date_kind) if date_kind else xlsx_number(raw)
    except (ValueError, decimal.InvalidOperation, OverflowError):
        return raw.strip()


# ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------
# Analysis: header x schema, observed types, schema change and line-by-line validation
# ---------------------------------------------------------------------------------------------------------------------------------------------

def match_header(cfg, table):
    """For each rule, the position in the file header (or None); and positions that are not of any rule (extra columns)."""
    header = table.header
    if len(set(header)) != len(header) or any(name == "" for name in header):
        raise Fatal("cabecalho_invalido")
    folded = {}
    for index, name in enumerate(header):
        folded.setdefault(name.casefold(), []).append(index)
    positions = {}
    for rule in cfg.rules:
        if rule.source in header:
            positions[rule.name] = header.index(rule.source)
        elif len(folded.get(rule.source.casefold(), [])) == 1:
            positions[rule.name] = folded[rule.source.casefold()][0]
        else:
            positions[rule.name] = None
    used = {index for index in positions.values() if index is not None}
    if len(used) != len([index for index in positions.values() if index is not None]):
        raise Fatal("cabecalho_invalido")
    extras = [index for index in range(len(header)) if index not in used]
    return positions, extras


def classify_text(cfg, text):
    """Class of a CSV cell to infer the column type: integer, decimal, date, timestamp, boolean or string."""
    if cfg.integer_re.match(text):
        return "integer"
    if cfg.decimal_re.match(text):
        return "decimal"
    if parse_date(cfg, text):
        return "date"
    if parse_timestamp(cfg, text):
        return "timestamp"
    if text.lower() in TRUE_WORDS or text.lower() in FALSE_WORDS:
        return "boolean"
    return "string"


def infer_csv_type(cfg, texts):
    """(type, larger number of decimal places) by most non-empty values; point errors go to quarantine."""
    seen = [text for text in texts if text != ""][:INFER_VALUES]
    if not seen:
        return "vazio", 0
    counts = {}
    scale = 0
    for text in seen:
        kind = classify_text(cfg, text)
        counts[kind] = counts.get(kind, 0) + 1
        if kind == "decimal":
            scale = max(scale, len(text.rsplit(cfg.decimal, 1)[-1]))
    total = len(seen)
    if counts.get("integer", 0) / total >= MAJORITY:
        return "integer", 0
    if (counts.get("integer", 0) + counts.get("decimal", 0)) / total >= MAJORITY:
        return "decimal", scale
    for kind in ("date", "timestamp", "boolean"):
        if counts.get(kind, 0) / total >= MAJORITY:
            return kind, 0
    return "string", 0


def declared_share(cfg, expected, texts):
    """Fraction of non-empty values that already fit the declared type (the majority inference of 80% does not decide alone in mixed columns)."""
    seen = [text for text in texts if text != ""][:INFER_VALUES]
    if not seen:
        return 0.0
    return sum(1 for text in seen if conforms(expected, classify_text(cfg, text))) / len(seen)


def conforms(expected, observed):
    return observed == "vazio" or expected == observed or expected == "string" or (expected == "decimal" and observed == "integer") or (expected == "timestamp" and observed == "date")


def observed_parquet_type(table, name):
    column = table.observed[name]
    return column["type"], int(column.get("scale") or 0)


def analyze(cfg, table):
    """Header x schema declared. Returns (applicant columns, changes, type and position of each candidate column)."""
    positions, extras = match_header(cfg, table)
    declared_present = [rule for rule in cfg.rules if positions[rule.name] is not None]
    if not declared_present or any(positions[name] is None for name in cfg.key):
        raise Fatal("cabecalho_invalido")
    changes, candidates = [], []
    taken = {rule.name for rule in cfg.rules}
    columns_text = {}
    if table.observed is None:
        for index in range(len(table.header)):
            columns_text[index] = [(cells[index].strip() if cells is not None and index < len(cells) else "") for _, cells, early in table.records]
    for rule in cfg.rules:
        index = positions[rule.name]
        if index is None:
            changes.append({"column": rule.name, "kind": "coluna_ausente", "before": rule.type, "after": None, "compatible": False})
            continue
        if table.observed is None:
            kind, scale = infer_csv_type(cfg, columns_text[index])
            # Mixed column without clear majority: if half or more of the values fit in the declared type, the rest is line error (quarantine), not schema change.
            if kind == "string" and rule.type != "string" and declared_share(cfg, rule.type, columns_text[index]) >= 0.5:
                kind = rule.type
        else:
            kind, scale = observed_parquet_type(table, table.header[index])
        if conforms(rule.type, kind):
            candidates.append({"rule": rule, "index": index, "type": rule.type, "precision": rule.precision, "scale": rule.scale, "retyped": False, "extra": False})
        else:
            changes.append({"column": rule.name, "kind": "tipo_alterado", "before": rule.type, "after": kind, "compatible": False})
            precision, new_scale = (18, min(scale, 12)) if kind == "decimal" else (None, None)
            candidates.append({"rule": rule, "index": index, "type": kind, "precision": precision, "scale": new_scale, "retyped": True, "extra": False})
    for index in extras:
        name = column_id(table.header[index])
        if name is None or name in taken:
            raise Fatal("cabecalho_invalido")
        taken.add(name)
        if table.observed is None:
            kind, scale = infer_csv_type(cfg, columns_text[index])
        else:
            kind, scale = observed_parquet_type(table, table.header[index])
        kind = "string" if kind == "vazio" else kind
        precision, new_scale = (18, min(scale, 12)) if kind == "decimal" else (None, None)
        changes.append({"column": name, "kind": "coluna_nova", "before": None, "after": kind, "compatible": True})
        candidates.append({"rule": None, "name": name, "index": index, "type": kind, "precision": precision, "scale": new_scale, "retyped": False, "extra": True})
    return candidates, changes


def candidate_logical(candidate):
    rule = candidate["rule"]
    name = rule.name if rule else candidate["name"]
    # New column of the file is always unmanageable (compliant evolution); the reset keeps the required declared.
    nullable = True if candidate["extra"] else rule.nullable
    return logical_column(name, candidate["type"], nullable, candidate["precision"], candidate["scale"])


def cut(text):
    text = text.strip()
    return text if len(text) <= SAMPLE_VALUE_CHARS else text[:SAMPLE_VALUE_CHARS]


def sample_of(candidates, cells):
    """Sample drawn from the line: only declared columns; sensitive turns `***`; absent cell turns null."""
    if cells is None:
        return {}
    sample = {}
    for candidate in candidates:
        rule = candidate["rule"]
        if rule is None:
            continue
        if candidate["index"] >= len(cells):
            sample[rule.name] = None
            continue
        cell = cells[candidate["index"]]
        if rule.sensitive:
            sample[rule.name] = "***"
        elif cell is None:
            sample[rule.name] = None
        else:
            sample[rule.name] = cut(cell if isinstance(cell, str) else str(cell))
    return sample


def validate_rows(cfg, table, candidates):
    """Accepted lines (Python values in order of candidate columns) and complete quarantine in memory (sample is cut later)."""
    accepted, quarantined = [], []
    keys_seen = set()
    key_positions = [i for i, candidate in enumerate(candidates) if candidate["rule"] is not None and candidate["rule"].name in cfg.key]
    typed = table.observed is not None
    width = len(table.header)
    for line, cells, early in table.records:
        if early is not None:
            quarantined.append((line, [("(linha)", early)], {}))  # quotes that do not close or line too big: no cell is reliable
            continue
        if len(cells) != width:
            # Number of cells other than the header (quote-free comma, column plus or minus): cells have shifted and the value of a sensitive or prohibited column may have
            # fallen into a allowed column. No sample: only the reason and the number of the row.
            quarantined.append((line, [("(linha)", "formato_invalido")], {}))
            continue
        row, reasons = [], []
        for candidate in candidates:
            rule = candidate["rule"]
            name = rule.name if rule else candidate["name"]
            cell = cells[candidate["index"]]
            column = candidate_logical(candidate)
            as_rule = rule if rule is not None and not candidate["retyped"] else TypeOnly(candidate, column)
            if typed:
                value, code = (None, None) if cell is None else convert_typed(as_rule, cell)
                text = None
            else:
                text = cell.strip()
                if text == "":
                    value, code = None, None
                else:
                    value, code = convert_text(cfg, as_rule, text)
            if code is None and value is None:
                if not column["nullable"]:
                    code = "campo_obrigatorio_ausente"
            elif code is None and rule is not None and not candidate["retyped"]:
                code = check_domain(rule, value, text)
            if code is not None and len(reasons) < MAX_REASONS:
                reasons.append((name, code))
            row.append(value)
        if not reasons and key_positions:
            key = tuple(row[i] for i in key_positions)
            if key in keys_seen:
                reasons.append((candidates[key_positions[0]]["rule"].name, "chave_duplicada"))
            else:
                keys_seen.add(key)
        if reasons:
            quarantined.append((line, reasons, sample_of(candidates, cells)))
        else:
            accepted.append(row)
    return accepted, quarantined


class TypeOnly:
    """Minimum rule (only type, precision and scale) for retyped or new column: no pattern, list or limits."""

    def __init__(self, candidate, column):
        self.type = candidate["type"]
        self.precision = candidate["precision"]
        self.scale = candidate["scale"]
        self.nullable = column["nullable"]
        self.pattern = self.allowed = self.min = self.max = self.exclusive_min = None


# ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------------------------------------------------------------------------

def jsonable(value):
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, decimal.Decimal):
        return format(value, "f")
    if isinstance(value, datetime.datetime):
        return value.astimezone(EPOCH_UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    if isinstance(value, datetime.date):
        return value.isoformat()
    if isinstance(value, (bytes, bytearray)):
        return hashlib.sha256(bytes(value)).hexdigest()
    raise ValueError("value")


def rows_digest(columns, rows):
    body = json.dumps([columns, [[jsonable(cell) for cell in row] for row in rows]], sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return "sha256:" + hashlib.sha256(body.encode("utf-8")).hexdigest()


def varint_size(number):
    size = 1
    while number >= 0x80:
        number >>= 7
        size += 1
    return size


def parquet_size_bound(columns, rows):
    """Upper limit of the size of Parquet that the writer of the worker (PLAIN, without compression, one page per column) writes to these lines."""
    total = 12 + 512  # PAR1, footer size, PAR1 and the fixed footer
    for index, column in enumerate(columns):
        kind = column["type"]
        total += 256 + 2 * len(column["name"])  # page header, column metadata and schema element
        defined = levels = payload = 0
        previous, run = None, 0
        for row in rows:
            value = row[index]
            present = value is not None
            if present != previous:
                levels += varint_size(run << 1) + 1 if run else 0
                previous, run = present, 0
            run += 1
            if not present:
                continue
            defined += 1
            if kind == "string":
                payload += 4 + len(value.encode("utf-8"))
            elif kind == "binary":
                payload += 4 + len(value)
            elif kind in ("integer", "decimal", "timestamp"):
                payload += 8
            elif kind == "date":
                payload += 4
        if kind == "boolean":
            payload = (defined + 7) // 8
        if column["nullable"]:
            levels += varint_size(run << 1) + 1 if run else 0
            payload += 4 + levels  # definition levels in races (varint of size and value)
        total += payload
    return total


# --------------------------------------------------------------------------------------------------------------------------------------------
# Text, XML and Avro (DAT-248: the other formats of Databricks Create or modify table)
# ---------------------------------------------------------------------------------------------------------------------------------------------

def decoded_text(cfg, data):
    if len(data) > MAX_FILE_BYTES:
        raise Fatal("arquivo_invalido")
    try:
        text = data.decode(ENCODINGS[cfg.encoding])
    except UnicodeDecodeError:
        raise Fatal("codificacao_invalida") from None
    if "\x00" in text:
        raise Fatal("arquivo_invalido")
    return text


def parse_text(cfg, data):
    """Text: Each non-empty line is a record of a column, `value` (Databricks text format). There is no header in the file."""
    lines = [line[:-1] if line.endswith("\r") else line for line in decoded_text(cfg, data).split("\n")]
    numbered = [(number, line) for number, line in enumerate(lines, start=1) if line.strip() != ""]
    if not numbered:
        raise Fatal("arquivo_invalido")
    if len(numbered) > cfg.max_rows:
        raise Fatal("linhas_demais")
    return Table(["value"], [(number, None, "linha_grande_demais") if len(line) > cfg.max_line else (number, [line], None) for number, line in numbered])


def xml_text(node):
    return "".join(node.itertext()).strip()


def parse_xml(cfg, data):
    """XML: the root children with the label of the first of them are the records. Attribute -> `_nome`; simple child -> column; childless
    record text -> `_VALUE` (Databricks XML reader conventions). DOCTYPE/ENTITY refuses the file (entity expansion)."""
    if len(data) > MAX_FILE_BYTES:
        raise Fatal("arquivo_invalido")
    check_prolog(data[:65_536])
    try:
        root = ElementTree.fromstring(data)
    except (ElementTree.ParseError, ValueError):
        raise Fatal("arquivo_invalido") from None
    children = [child for child in root if isinstance(child.tag, str)]
    if not children:
        raise Fatal("arquivo_invalido")
    tag = local(children[0].tag)
    rows = [child for child in children if local(child.tag) == tag]
    if len(rows) > cfg.max_rows:
        raise Fatal("linhas_demais")
    items, header, seen = [], [], set()
    for number, row in enumerate(rows, start=1):
        cells, bad = {}, False
        for name, value in row.attrib.items():
            cells["_" + local(name)] = value
        fields = [child for child in row if isinstance(child.tag, str)]
        if not fields and (row.text or "").strip():
            cells["_VALUE"] = row.text.strip()
        for child in fields:
            name = local(child.tag)
            if name in cells or any(isinstance(grand.tag, str) for grand in child) or child.attrib:
                bad = True
                break
            cells[name] = xml_text(child)
        if bad:
            items.append((number, None))
            continue
        for name in cells:
            if name not in seen:
                seen.add(name)
                header.append(name)
                if len(header) > MAX_COLUMNS:
                    raise Fatal("cabecalho_invalido")
        items.append((number, cells))
    if not header:
        raise Fatal("cabecalho_invalido")
    records = [(number, None, "formato_invalido") if cells is None else (number, [cells.get(name, "") for name in header], None) for number, cells in items]
    return Table(header, records)


AVRO_MAGIC = b"Obj\x01"
AVRO_PRIMITIVES = frozenset(("null", "boolean", "int", "long", "float", "double", "bytes", "string"))
AVRO_EPOCH_DAY = datetime.date(1970, 1, 1)


class AvroReader:
    """Avro binary reading on already memory bytes: integers in variable size zigzag, bytes and text with the size before."""

    def __init__(self, data):
        self.data, self.pos = data, 0

    def take(self, size):
        if size < 0 or self.pos + size > len(self.data):
            raise Fatal("arquivo_invalido")
        chunk = self.data[self.pos:self.pos + size]
        self.pos += size
        return chunk

    def long(self):
        shift, value = 0, 0
        while True:
            byte = self.take(1)[0]
            value |= (byte & 0x7F) << shift
            if not byte & 0x80:
                break
            shift += 7
            if shift > 63:
                raise Fatal("arquivo_invalido")
        return (value >> 1) ^ -(value & 1)

    def bytes(self):
        return self.take(self.long())


def avro_schema(schema, names, depth=0):
    """Scheme -> resolved form (names exchanged by definition). Type named repeated or too deep rejects the file."""
    if depth > 32:
        raise Fatal("arquivo_invalido")
    if isinstance(schema, str):
        if schema in AVRO_PRIMITIVES:
            return {"type": schema}
        if schema in names:
            return names[schema]
        raise Fatal("arquivo_invalido")
    if isinstance(schema, list):
        return {"type": "union", "branches": [avro_schema(branch, names, depth + 1) for branch in schema]}
    if not isinstance(schema, dict):
        raise Fatal("arquivo_invalido")
    kind = schema.get("type")
    if kind in ("record", "error", "enum", "fixed"):
        name = schema.get("name")
        if not isinstance(name, str):
            raise Fatal("arquivo_invalido")
        resolved = dict(schema)
        names[name] = resolved
        if kind in ("record", "error"):
            fields = schema.get("fields")
            if not isinstance(fields, list):
                raise Fatal("arquivo_invalido")
            resolved["fields"] = [(field["name"], avro_schema(field["type"], names, depth + 1)) for field in fields if isinstance(field, dict) and isinstance(field.get("name"), str)]
        if kind == "fixed" and (not isinstance(schema.get("size"), int) or not 0 <= schema["size"] <= 1 << 20):
            raise Fatal("arquivo_invalido")
        return resolved
    if kind == "array":
        return {"type": "array", "items": avro_schema(schema.get("items"), names, depth + 1)}
    if kind == "map":
        return {"type": "map", "values": avro_schema(schema.get("values"), names, depth + 1)}
    if kind in AVRO_PRIMITIVES or kind in names or isinstance(kind, (dict, list)):
        resolved = dict(avro_schema(kind, names, depth + 1))
        for extra in ("logicalType", "precision", "scale"):
            if extra in schema:
                resolved[extra] = schema[extra]
        return resolved
    raise Fatal("arquivo_invalido")


def avro_read(reader, schema, depth=0):
    """A value; the nestled one (record, list, map) is also read whole for the next record to start at the right place."""
    if depth > 64:
        raise Fatal("arquivo_invalido")
    kind = schema["type"]
    if kind == "null":
        return None
    if kind == "boolean":
        return reader.take(1)[0] != 0
    if kind in ("int", "long"):
        return reader.long()
    if kind == "float":
        return struct.unpack("<f", reader.take(4))[0]
    if kind == "double":
        return struct.unpack("<d", reader.take(8))[0]
    if kind == "bytes":
        return reader.bytes()
    if kind == "string":
        try:
            return reader.bytes().decode("utf-8")
        except UnicodeDecodeError:
            raise Fatal("arquivo_invalido") from None
    if kind == "fixed":
        return reader.take(schema["size"])
    if kind == "enum":
        symbols, index = schema.get("symbols") or [], reader.long()
        if not 0 <= index < len(symbols):
            raise Fatal("arquivo_invalido")
        return symbols[index]
    if kind == "union":
        index = reader.long()
        if not 0 <= index < len(schema["branches"]):
            raise Fatal("arquivo_invalido")
        return avro_read(reader, schema["branches"][index], depth + 1)
    if kind in ("record", "error"):
        return {name: avro_read(reader, field, depth + 1) for name, field in schema["fields"]}
    if kind in ("array", "map"):
        items = [] if kind == "array" else {}
        while True:
            count = reader.long()
            if count == 0:
                return items
            if count < 0:
                count = -count
                reader.long()  # block size in bytes
            for _ in range(count):
                if kind == "array":
                    items.append(avro_read(reader, schema["items"], depth + 1))
                else:
                    key = reader.bytes().decode("utf-8", "replace")
                    items[key] = avro_read(reader, schema["values"], depth + 1)
    raise Fatal("arquivo_invalido")


def avro_cell(schema, value):
    """Avro value -> the text of a CSV cell (date AAAA-MM-DD, date and time in UTC, decimal with point; nested as JSON text)."""
    if schema["type"] == "union":
        if value is None:
            return ""
        # Optional field (null and type) uses the logical type of branch; multiple-type union turns the text of the read value.
        branches = [b for b in schema["branches"] if b["type"] != "null"]
        return avro_cell(branches[0], value) if len(branches) == 1 else plain_cell(value)
    logical = schema.get("logicalType")
    if value is None:
        return ""
    if schema["type"] in ("array", "map", "record", "error"):
        # List, map and nested record saw the JSON text of the value (the table has simple columns); bytes within them go on base64.
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False, default=lambda v: base64.b64encode(v).decode("ascii") if isinstance(v, bytes) else str(v))
    if logical == "date" and isinstance(value, int):
        return (AVRO_EPOCH_DAY + datetime.timedelta(days=value)).isoformat()
    if logical in ("timestamp-millis", "timestamp-micros") and isinstance(value, int):
        micros = value * 1000 if logical == "timestamp-millis" else value
        moment = datetime.datetime(1970, 1, 1, tzinfo=EPOCH_UTC) + datetime.timedelta(microseconds=micros)
        return moment.strftime("%Y-%m-%dT%H:%M:%S.%f") + "Z"
    if logical == "decimal" and isinstance(value, bytes) and isinstance(schema.get("scale", 0), int):
        number = int.from_bytes(value, "big", signed=True) if value else 0
        return format(decimal.Decimal(number).scaleb(-schema.get("scale", 0)), "f")
    return plain_cell(value)


def plain_cell(value):
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            raise ValueError("non-finite")
        return repr(value)
    if isinstance(value, bytes):
        return base64.b64encode(value).decode("ascii")
    return json_cell(value)


def snappy_block(block, limit):
    """Avro's "snappy" codec (Spark's default): the block in Snappy's raw format followed by CRC32 (4 bytes, big-endian) of the decompressed
    bytes. Standard library only: varint size, then literal and back copies. Size above `limit`, copy out of what has already come out or
    different CRC is ValueError (file is rejected)."""
    data, crc = block[:-4], block[-4:]
    if len(crc) != 4:
        raise ValueError("snappy curto")
    pos, size, shift = 0, 0, 0
    while True:
        if pos >= len(data) or shift > 28:
            raise ValueError("snappy: tamanho")
        byte = data[pos]
        pos += 1
        size |= (byte & 0x7F) << shift
        if not byte & 0x80:
            break
        shift += 7
    if size > limit:
        raise ValueError("snappy: grande demais")
    out = bytearray()
    while pos < len(data):
        tag = data[pos]
        pos += 1
        kind = tag & 3
        if kind == 0:
            length = tag >> 2
            if length >= 60:
                extra = length - 59
                length = int.from_bytes(data[pos:pos + extra], "little")
                pos += extra
            length += 1
            if pos + length > len(data):
                raise ValueError("snappy: literal")
            out += data[pos:pos + length]
            pos += length
        else:
            if kind == 1:
                length, offset = ((tag >> 2) & 7) + 4, ((tag >> 5) << 8) | (data[pos] if pos < len(data) else 0)
                pos += 1
            else:
                width = 2 if kind == 2 else 4
                length, offset = (tag >> 2) + 1, int.from_bytes(data[pos:pos + width], "little")
                pos += width
            if pos > len(data) or offset == 0 or offset > len(out):
                raise ValueError("Snappy: copy")
            pattern = out[-offset:]
            out += pattern[:length] if offset >= length else (pattern * (length // offset + 1))[:length]
        if len(out) > size:
            raise ValueError("Snappy: bigger than declared")
    if len(out) != size or zlib.crc32(out) != int.from_bytes(crc, "big"):
        raise ValueError("Snappy: size or CRC")
    return bytes(out)


# --- Zstandard (RFC 8878), read only, without dictionary: Avro codec. Python 3.12 of the sandbox does not have zstd in the default library.
ZSTD_MAGIC = 0xFD2FB528
ZSTD_LL_DEFAULT = (4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1)
ZSTD_ML_DEFAULT = (1, 4, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1, -1)
ZSTD_OF_DEFAULT = (1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1)
ZSTD_LL_CODES = tuple((code, 0) for code in range(16)) + ((16, 1), (18, 1), (20, 1), (22, 1), (24, 2), (28, 2), (32, 3), (40, 3), (48, 4), (64, 6), (128, 7), (256, 8),
                                                          (512, 9), (1024, 10), (2048, 11), (4096, 12), (8192, 13), (16384, 14), (32768, 15), (65536, 16))
ZSTD_ML_CODES = tuple((code + 3, 0) for code in range(32)) + ((35, 1), (37, 1), (39, 1), (41, 1), (43, 2), (47, 2), (51, 3), (59, 3), (67, 4), (83, 4), (99, 5), (131, 7),
                                                              (259, 8), (515, 9), (1027, 10), (2051, 11), (4099, 12), (8195, 13), (16387, 14), (32771, 15), (65539, 16))


class ZstdForward:
    """Bits read from start to finish (head of FSE tables)."""

    def __init__(self, data):
        self.data, self.bit = data, 0

    def read(self, count):
        start = self.bit >> 3
        if (self.bit + count + 7) >> 3 > len(self.data):
            raise ValueError("zstd: truncated table")
        value = int.from_bytes(self.data[start:start + 4], "little") >> (self.bit & 7)
        self.bit += count
        return value & ((1 << count) - 1)


class ZstdBackward:
    """Read-through flow from end to start, after mark-up bit; read-over starts returns zeros (as the format tells)."""

    def __init__(self, data):
        if not data or data[-1] == 0:
            raise ValueError("zstd: flow without marking")
        self.data, self.pos = data, len(data) * 8 - 9 + data[-1].bit_length()

    def read(self, count):
        if count == 0:
            return 0
        self.pos -= count
        low = self.pos
        if low >= 0:
            start = low >> 3
            return (int.from_bytes(self.data[start:(low + count + 7) >> 3], "little") >> (low & 7)) & ((1 << count) - 1)
        have = count + low
        if have <= 0:
            return 0
        return (int.from_bytes(self.data[:(have + 7) >> 3], "little") & ((1 << have) - 1)) << -low


def zstd_fse_counts(reader, max_log, max_symbol):
    log = reader.read(4) + 5
    if log > max_log:
        raise ValueError("zstd: precision")
    remaining, counts = 1 << log, []
    while remaining > 0:
        if len(counts) > max_symbol:
            raise ValueError("zstd: too many symbols")
        bits = (remaining + 1).bit_length()
        value = reader.read(bits)
        lower = (1 << (bits - 1)) - 1
        threshold = (1 << bits) - 1 - (remaining + 1)
        if value & lower < threshold:
            reader.bit -= 1
            value &= lower
        elif value > lower:
            value -= threshold
        count = value - 1
        remaining -= -count if count < 0 else count
        counts.append(count)
        if count == 0:
            while True:
                repeat = reader.read(2)
                counts.extend([0] * repeat)
                if repeat != 3:
                    break
    if remaining != 0 or len(counts) > max_symbol + 1:
        raise ValueError("zstd: distribution")
    return log, counts


def zstd_fse_table(log, counts):
    size = 1 << log
    symbols, state = [0] * size, [0] * len(counts)
    high = size
    for symbol, count in enumerate(counts):
        if count == -1:
            high -= 1
            symbols[high] = symbol
            state[symbol] = 1
    step, mask, position = (size >> 1) + (size >> 3) + 3, size - 1, 0
    for symbol, count in enumerate(counts):
        if count <= 0:
            continue
        state[symbol] = count
        for _ in range(count):
            symbols[position] = symbol
            position = (position + step) & mask
            while position >= high:
                position = (position + step) & mask
    if position != 0:
        raise ValueError("zstd: table")
    bits, base = [0] * size, [0] * size
    for index in range(size):
        symbol = symbols[index]
        following = state[symbol]
        state[symbol] += 1
        bits[index] = log - (following.bit_length() - 1)
        base[index] = (following << bits[index]) - size
    return log, symbols, bits, base


def zstd_rle_table(symbol):
    return 0, [symbol], [0], [0]


def zstd_huffman_weights(data):
    head = data[0]
    if head >= 128:
        count = head - 127
        packed = data[1:1 + (count + 1) // 2]
        if len(packed) < (count + 1) // 2:
            raise ValueError("zstd: pesos")
        weights = [(packed[i // 2] >> 4) if i % 2 == 0 else (packed[i // 2] & 15) for i in range(count)]
        return weights, 1 + (count + 1) // 2
    if head == 0 or 1 + head > len(data):
        raise ValueError("zstd: pesos")
    body = data[1:1 + head]
    forward = ZstdForward(body)
    log, counts = zstd_fse_counts(forward, 6, 255)
    table = zstd_fse_table(log, counts)
    stream = ZstdBackward(body[(forward.bit + 7) >> 3:])
    first, second = stream.read(log), stream.read(log)
    weights = []
    while len(weights) < 255:
        weights.append(table[1][first])
        first = table[3][first] + stream.read(table[2][first])
        if stream.pos < 0:
            weights.append(table[1][second])
            break
        weights.append(table[1][second])
        second = table[3][second] + stream.read(table[2][second])
        if stream.pos < 0:
            weights.append(table[1][first])
            break
    return weights, 1 + head


def zstd_huffman_table(weights):
    if not weights or max(weights) > 11:
        raise ValueError("zstd: huffman")
    total = sum(1 << (w - 1) for w in weights if w)
    max_bits = total.bit_length()
    rest = (1 << max_bits) - total
    if total == 0 or rest & (rest - 1):
        raise ValueError("zstd: huffman")
    weights = weights + [rest.bit_length()]
    if max_bits > 11 or len(weights) > 256:
        raise ValueError("zstd: huffman")
    lengths = [max_bits + 1 - w if w else 0 for w in weights]
    size = 1 << max_bits
    rank = [0] * (max_bits + 2)
    for length in lengths:
        if length:
            rank[length] += 1
    start = [0] * (max_bits + 2)
    for length in range(max_bits, 0, -1):
        start[length - 1] = start[length] + rank[length] * (1 << (max_bits - length))
    symbols, bits = [0] * size, [0] * size
    for symbol, length in enumerate(lengths):
        if not length:
            continue
        span = 1 << (max_bits - length)
        code = start[length]
        symbols[code:code + span] = [symbol] * span
        bits[code:code + span] = [length] * span
        start[length] += span
    return max_bits, symbols, bits


def zstd_huffman_stream(table, data, expected):
    max_bits, symbols, bits = table
    stream, mask, out = ZstdBackward(data), (1 << table[0]) - 1, bytearray()
    state = stream.read(max_bits)
    while stream.pos > -max_bits:
        out.append(symbols[state])
        width = bits[state]
        state = ((state << width) | stream.read(width)) & mask
        if len(out) > expected:
            raise ValueError("zstd: literais")
    if stream.pos != -max_bits or len(out) != expected:
        raise ValueError("zstd: literais")
    return out


def zstd_literals(block, frame):
    kind, form = block[0] & 3, (block[0] >> 2) & 3
    if kind in (0, 1):
        if form in (0, 2):
            size, used = block[0] >> 3, 1
        elif form == 1:
            size, used = (block[0] >> 4) | (block[1] << 4), 2
        else:
            size, used = (block[0] >> 4) | (block[1] << 4) | (block[2] << 12), 3
        if kind == 0:
            if used + size > len(block):
                raise ValueError("zstd: literais")
            return bytes(block[used:used + size]), used + size
        if used >= len(block):
            raise ValueError("zstd: literais")
        return bytes([block[used]]) * size, used + 1
    width = (3, 3, 4, 5)[form]
    if width > len(block):
        raise ValueError("zstd: literais")
    head = int.from_bytes(block[:width], "little")
    field = (10, 10, 14, 18)[form]
    size, compressed = (head >> 4) & ((1 << field) - 1), (head >> (4 + field)) & ((1 << field) - 1)
    streams = 1 if form == 0 else 4
    if size > 128 << 10 or width + compressed > len(block):
        raise ValueError("zstd: literais")
    data = block[width:width + compressed]
    if kind == 2:
        weights, used = zstd_huffman_weights(data)
        frame["huffman"] = zstd_huffman_table(weights)
        data = data[used:]
    elif frame.get("huffman") is None:
        raise ValueError("zstd: huffman absent")
    table = frame["huffman"]
    if streams == 1:
        return bytes(zstd_huffman_stream(table, data, size)), width + compressed
    if len(data) < 6:
        raise ValueError("zstd: literais")
    sizes = [int.from_bytes(data[i:i + 2], "little") for i in (0, 2, 4)]
    each = (size + 3) // 4
    parts, offset, out = [], 6, bytearray()
    for index in range(4):
        length = sizes[index] if index < 3 else len(data) - offset
        if length < 0 or offset + length > len(data):
            raise ValueError("zstd: literais")
        out += zstd_huffman_stream(table, data[offset:offset + length], each if index < 3 else size - 3 * each)
        offset += length
    return bytes(out), width + compressed


ZSTD_TABLES = {}


def zstd_default(name):
    if name not in ZSTD_TABLES:
        log, counts = {"ll": (6, ZSTD_LL_DEFAULT), "ml": (6, ZSTD_ML_DEFAULT), "of": (5, ZSTD_OF_DEFAULT)}[name]
        ZSTD_TABLES[name] = zstd_fse_table(log, list(counts))
    return ZSTD_TABLES[name]


def zstd_sequences(block, literals, out, frame, limit):
    if not block:
        raise ValueError("zstd: sequences")
    head = block[0]
    if head == 0:
        out += literals
        return
    if head < 128:
        count, used = head, 1
    elif head < 255:
        count, used = ((head - 128) << 8) + block[1], 2
    else:
        count, used = block[1] + (block[2] << 8) + 0x7F00, 3
    if used >= len(block):
        raise ValueError("zstd: sequences")
    modes = block[used]
    used += 1
    if modes & 3:
        raise ValueError("zstd: modo reservado")
    tables = []
    for name, shift, max_log, max_symbol in (("ll", 6, 9, 35), ("of", 4, 8, 31), ("ml", 2, 9, 52)):
        mode = (modes >> shift) & 3
        if mode == 0:
            table = zstd_default(name)
        elif mode == 1:
            if used >= len(block) or block[used] > max_symbol:
                raise ValueError("zstd: rle")
            table = zstd_rle_table(block[used])
            used += 1
        elif mode == 2:
            reader = ZstdForward(block[used:])
            table = zstd_fse_table(*zstd_fse_counts(reader, max_log, max_symbol))
            used += (reader.bit + 7) >> 3
        else:
            table = frame["fse"].get(name)
            if table is None:
                raise ValueError("zstd: missing repeated table")
        frame["fse"][name] = table
        tables.append(table)
    ll, of, ml = tables
    stream = ZstdBackward(block[used:])
    ll_state, of_state, ml_state = stream.read(ll[0]), stream.read(of[0]), stream.read(ml[0])
    history, cursor = frame["history"], 0
    for number in range(count):
        of_code, ml_code, ll_code = of[1][of_state], ml[1][ml_state], ll[1][ll_state]
        if of_code > 31 or ml_code > 52 or ll_code > 35:
            raise ValueError("zstd: code")
        offset_value = (1 << of_code) + stream.read(of_code)
        match_base, match_bits = ZSTD_ML_CODES[ml_code]
        match = match_base + stream.read(match_bits)
        literal_base, literal_bits = ZSTD_LL_CODES[ll_code]
        length = literal_base + stream.read(literal_bits)
        if number + 1 < count:
            ll_state = ll[3][ll_state] + stream.read(ll[2][ll_state])
            ml_state = ml[3][ml_state] + stream.read(ml[2][ml_state])
            of_state = of[3][of_state] + stream.read(of[2][of_state])
        if offset_value > 3:
            offset = offset_value - 3
            history[2], history[1], history[0] = history[1], history[0], offset
        else:
            index = offset_value - 1 + (1 if length == 0 else 0)
            if index == 0:
                offset = history[0]
            else:
                offset = history[index] if index < 3 else history[0] - 1
                if index > 1:
                    history[2] = history[1]
                history[1], history[0] = history[0], offset
        if cursor + length > len(literals):
            raise ValueError("zstd: literais")
        out += literals[cursor:cursor + length]
        cursor += length
        if offset <= 0 or offset > len(out) or len(out) + match > limit:
            raise ValueError("zstd: copy")
        start = len(out) - offset
        if offset >= match:
            out += out[start:start + match]
        else:
            for index in range(match):
                out.append(out[start + index])
    if stream.pos != 0:
        raise ValueError("zstd: sequences")
    out += literals[cursor:]


def zstd_xxh64(data):
    """XXH64 with 0 seed (the sum of the contents of the zstd frame uses the 32 bits of bass)."""
    p1, p2, p3, p4, p5, m = 11400714785074694791, 14029467366897019727, 1609587929392839161, 9650029242287828579, 2870177450012600261, (1 << 64) - 1
    rot = lambda x, r: ((x << r) | (x >> (64 - r))) & m
    def rnd(acc, lane):
        return (rot((acc + lane * p2) & m, 31) * p1) & m
    size, index = len(data), 0
    if size >= 32:
        v = [(p1 + p2) & m, p2, 0, (-p1) & m]
        while index + 32 <= size:
            for lane in range(4):
                v[lane] = rnd(v[lane], int.from_bytes(data[index:index + 8], "little"))
                index += 8
        acc = (rot(v[0], 1) + rot(v[1], 7) + rot(v[2], 12) + rot(v[3], 18)) & m
        for lane in v:
            acc = ((acc ^ rnd(0, lane)) * p1 + p4) & m
    else:
        acc = p5
    acc = (acc + size) & m
    while index + 8 <= size:
        acc = (rot(acc ^ rnd(0, int.from_bytes(data[index:index + 8], "little")), 27) * p1 + p4) & m
        index += 8
    if index + 4 <= size:
        acc = (rot(acc ^ (int.from_bytes(data[index:index + 4], "little") * p1) & m, 23) * p2 + p3) & m
        index += 4
    while index < size:
        acc = (rot(acc ^ (data[index] * p5) & m, 11) * p1) & m
        index += 1
    acc ^= acc >> 33
    acc = (acc * p2) & m
    acc ^= acc >> 29
    acc = (acc * p3) & m
    return acc ^ (acc >> 32)


def zstd_decompress(data, limit):
    """Zstd frames followed (and jump frames); each block of Avro is a frame. Output limit against decompression pump."""
    out, position = bytearray(), 0
    while position < len(data):
        if position + 4 > len(data):
            raise ValueError("zstd: quadro")
        magic = int.from_bytes(data[position:position + 4], "little")
        if magic & 0xFFFFFFF0 == 0x184D2A50:
            skip = int.from_bytes(data[position + 4:position + 8], "little")
            position += 8 + skip
            if position > len(data):
                raise ValueError("zstd: quadro")
            continue
        if magic != ZSTD_MAGIC or position + 5 > len(data):
            raise ValueError("zstd: quadro")
        descriptor = data[position + 4]
        position += 5
        size_flag, single, checksum, dictionary = descriptor >> 6, (descriptor >> 5) & 1, (descriptor >> 2) & 1, descriptor & 3
        if descriptor & 8:
            raise ValueError("zstd: reservado")
        if not single:
            position += 1
        dictionary_bytes = (0, 1, 2, 4)[dictionary]
        if dictionary_bytes and int.from_bytes(data[position:position + dictionary_bytes], "little"):
            raise ValueError("zstd: dictionary")
        position += dictionary_bytes
        size_bytes = (1 if single else 0, 2, 4, 8)[size_flag]
        declared = None
        if size_bytes:
            declared = int.from_bytes(data[position:position + size_bytes], "little") + (256 if size_bytes == 2 else 0)
            position += size_bytes
        if declared is not None and declared > limit - len(out):
            raise ValueError("zstd: grande demais")
        frame, begin = {"huffman": None, "fse": {}, "history": [1, 4, 8]}, len(out)
        # Copies only reach the frame itself: a buffer per frame.
        content = bytearray()
        while True:
            if position + 3 > len(data):
                raise ValueError("zstd: bloco")
            head = int.from_bytes(data[position:position + 3], "little")
            position += 3
            last, kind, size = head & 1, (head >> 1) & 3, head >> 3
            if kind == 1:
                if position >= len(data) or size > 128 << 10:
                    raise ValueError("zstd: bloco")
                content += bytes([data[position]]) * size
                position += 1
            elif kind == 0 or kind == 2:
                if position + size > len(data) or size > 128 << 10:
                    raise ValueError("zstd: bloco")
                piece = data[position:position + size]
                position += size
                if kind == 0:
                    content += piece
                else:
                    literals, used = zstd_literals(piece, frame)
                    zstd_sequences(piece[used:], literals, content, frame, limit - begin)
            else:
                raise ValueError("zstd: bloco reservado")
            if len(content) > limit - begin:
                raise ValueError("zstd: grande demais")
            if last:
                break
        if declared is not None and declared != len(content):
            raise ValueError("zstd: tamanho")
        if checksum:
            if position + 4 > len(data) or int.from_bytes(data[position:position + 4], "little") != zstd_xxh64(bytes(content)) & 0xFFFFFFFF:
                raise ValueError("zstd: soma")
            position += 4
        out += content
    return bytes(out)


AVRO_CODECS = {"null": lambda block: block, "deflate": lambda block: zlib.decompress(block, -15), "bzip2": bz2.decompress, "xz": lzma.decompress,
               "snappy": lambda block: snappy_block(block, MAX_FILE_BYTES * 8), "zstandard": lambda block: zstd_decompress(block, MAX_FILE_BYTES * 8)}


def parse_avro(cfg, data):
    """Avro (object container file): the header scheme must be a record; each field is a column, each object a record."""
    if len(data) > MAX_FILE_BYTES or not data.startswith(AVRO_MAGIC):
        raise Fatal("arquivo_invalido")
    reader = AvroReader(data)
    reader.take(4)
    meta = avro_read(reader, {"type": "map", "values": {"type": "bytes"}})
    sync = reader.take(16)
    try:
        schema = avro_schema(json.loads(meta.get("avro.schema", b"").decode("utf-8")), {})
    except (ValueError, KeyError, TypeError, RecursionError):
        raise Fatal("arquivo_invalido") from None
    codec = AVRO_CODECS.get(meta.get("avro.codec", b"null").decode("utf-8", "replace"))
    if codec is None or schema["type"] not in ("record", "error"):
        raise Fatal("arquivo_invalido")
    header = [name for name, _ in schema["fields"]]
    if not header or len(header) > MAX_COLUMNS:
        raise Fatal("cabecalho_invalido")
    records, number, budget = [], 0, MAX_FILE_BYTES * 8
    while reader.pos < len(data):
        count, size = reader.long(), reader.long()
        if count < 0 or size < 0:
            raise Fatal("arquivo_invalido")
        try:
            block = codec(reader.take(size))
        except (zlib.error, OSError, lzma.LZMAError, ValueError, EOFError):
            raise Fatal("arquivo_invalido") from None
        budget -= len(block)
        if budget < 0:
            raise Fatal("arquivo_invalido")
        if reader.take(16) != sync:
            raise Fatal("arquivo_invalido")
        inner = AvroReader(block)
        for _ in range(count):
            number += 1
            if number > cfg.max_rows:
                raise Fatal("linhas_demais")
            row = avro_read(inner, schema)
            try:
                records.append((number, [avro_cell(field, row[name]) for name, field in schema["fields"]], None))
            except (ValueError, TypeError):
                records.append((number, None, "formato_invalido"))
    if not records:
        raise Fatal("arquivo_invalido")
    return Table(header, records)


READERS = {"csv": parse_csv, "json": parse_json, "xlsx": parse_xlsx, "text": parse_text, "xml": parse_xml, "avro": parse_avro}


def failure(code):
    return {"v": 1, "fatal": code, "rows": {"total": 0, "accepted": 0, "quarantined": 0}, "columns": [], "sources": {}, "drift": None, "quarantine": [], "acceptedDigest": None}


def analyze_file(parameters):
    """The entire analysis: (report, columns, lines accepted)."""
    cfg = Config(json.loads(parameters["config"]))
    data = read_file("file")
    expected = parameters.get("file_sha256")
    if expected and hashlib.sha256(data).hexdigest() != expected:
        raise ValueError("the file delivered is not what was sent")
    try:
        table = READERS.get(cfg.format, parse_parquet_rows)(cfg, data)
        candidates, changes = analyze(cfg, table)
        accepted, quarantined = validate_rows(cfg, table, candidates)
        columns_for_size = [candidate_logical(candidate) for candidate in candidates]
        if cfg.max_output is not None and parquet_size_bound(columns_for_size, accepted) > cfg.max_output - OUTPUT_RESERVE:
            raise Fatal("saida_grande_demais")
    except Fatal as stop:
        return failure(stop.code), [], []
    columns = [candidate_logical(candidate) for candidate in candidates]
    report = {
        "v": 1,
        "fatal": None,
        "rows": {"total": len(table.records), "accepted": len(accepted), "quarantined": len(quarantined)},
        "columns": columns,
        # Header text of each candidate column: the connector recognizes the new column (or retyped) by it after evolving.
        "sources": {column["name"]: table.header[candidate["index"]][:255] for column, candidate in zip(columns, candidates)},
        "drift": {"changes": changes} if changes else None,
        "quarantine": [{"line": line, "reasons": [{"column": column, "code": code} for column, code in reasons], "sample": sample} for line, reasons, sample in quarantined[:cfg.sample]],
        "acceptedDigest": rows_digest(columns, accepted),
    }
    return report, columns, accepted


def validate(parameters, secrets):
    """Step 1: the report."""
    report, _, _ = analyze_file(parameters)
    return report


def load(parameters, secrets):
    """Step 2: Save the accepted COMPLETA load from this file. The append/replace operation is from the publisher, never from the function."""
    report, columns, accepted = analyze_file(parameters)
    if report["fatal"] is not None:
        raise ValueError(report["fatal"])
    if report["acceptedDigest"] != parameters["expected_digest"]:
        raise ValueError("the accepted lines are not those that have been validated.")
    write_parquet(parameters["dataset"], columns, accepted)
    return {"v": 1, "rows": report["rows"], "acceptedDigest": report["acceptedDigest"]}


def load_zerobus(parameters, _secrets):
    columns = json.loads(parameters["columns"])
    rows = json.loads(read_file("file"))
    converted = []
    for row in rows:
        if len(row) != len(columns):
            raise ValueError("zerobus_row_width")
        converted.append([
            compact_cell(cell["type"], cell["value"])
            for cell in row
        ])
    write_parquet(parameters["dataset"], columns, converted)
    return {"rows": len(converted)}
