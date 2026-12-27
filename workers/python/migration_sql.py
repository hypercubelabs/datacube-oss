"""SQL static analysis for Migration Project; never performs input."""

import json
import logging
import resource
import sys

sys.path.insert(0, '/opt/datacube-libs')

import sqlglot
from sqlglot import exp
from sqlglot.errors import ErrorLevel, ParseError, SqlglotError


DIALECTS = {
    "T-SQL": "tsql",
    "Snowflake": "snowflake",
    "Redshift": "redshift",
    "Oracle": "oracle",
    "BigQuery": "bigquery",
    "Teradata": "teradata",
    "PostgreSQL": "postgres",
    "MySQL": "mysql",
}
MAX_SOURCE_BYTES = 256 * 1024
MAX_STATEMENTS = 1000
MAX_OUTPUT_BYTES = 512 * 1024


def analyze_sql(source: str, dialect: str, convert: bool = False) -> dict:
    if dialect not in DIALECTS or not isinstance(source, str) or not isinstance(convert, bool):
        raise ValueError("invalid migration request")
    if '\x00' in source or not source.strip() or len(source.encode("utf-8")) > MAX_SOURCE_BYTES:
        raise ValueError("invalid source size")
    try:
        statements = [item for item in sqlglot.parse(source, read=DIALECTS[dialect]) if item]
    except ParseError as error:
        return {"statements": [], "issues": [
            {"code": "parse_error", "line": item.get("line"), "column": item.get("col")}
            for item in error.errors[:20]
        ], "sql": None}
    if not statements or len(statements) > MAX_STATEMENTS:
        raise ValueError("invalid statement count")
    report, issues, converted = [], [], []
    for index, statement in enumerate(statements, 1):
        tables = sorted({
            ".".join(part.sql(dialect=DIALECTS[dialect]) for part in table.parts)
            for table in statement.find_all(exp.Table)
        } - {""})
        report.append({"index": index, "kind": statement.key, "tables": tables})
        if isinstance(statement, exp.Command) or any(statement.find_all(exp.Command)):
            issues.append({"code": "unsupported_statement", "statement": index})
            continue
        if convert:
            try:
                converted.append(statement.sql(dialect="databricks", unsupported_level=ErrorLevel.RAISE, pretty=True))
            except SqlglotError:
                issues.append({"code": "unsupported_conversion", "statement": index})
    result = ";\n\n".join(converted) + ";\n" if convert and not issues else None
    if result is not None and len(result.encode("utf-8")) > MAX_OUTPUT_BYTES:
        return {"statements": report, "issues": [{"code": "output_limit"}], "sql": None}
    return {"statements": report, "issues": issues, "sql": result}


def main() -> int:
    # The parser may register a warning containing SQL of an unsupported construction.
    logging.getLogger("sqlglot").disabled = True
    resource.setrlimit(resource.RLIMIT_CPU, (10, 11))
    try:
        stream = sys.stdin.buffer
        header = stream.readline(16)
        if not header.endswith(b'\n') or not header[:-1].isdigit():
            raise ValueError("invalid header")
        size = int(header)
        if not 0 < size <= 1572864:
            raise ValueError("input limit")
        raw = stream.read(size)
        if len(raw) != size:
            raise ValueError("invalid frame")
        job = json.loads(raw)
        if (not isinstance(job, dict) or job.get('v') != 1
                or job.get('source') != 'migration-sql-v1' or job.get('entrypoint') != 'analyze'
                or any(job.get(field) for field in ('inputs', 'files', 'secrets', 'udfs'))):
            raise ValueError("invalid job")
        payload = job.get('parameters')
        if not isinstance(payload, dict) or set(payload) != {"source", "dialect", "convert"}:
            raise ValueError("invalid envelope")
        output = json.dumps(analyze_sql(**payload), ensure_ascii=False, separators=(",", ":"))
        if len(output.encode("utf-8")) > MAX_OUTPUT_BYTES + 128 * 1024:
            output = '{"statements":[],"issues":[{"code":"output_limit"}],"sql":null}'
        sys.stdout.write('{"v":1,"ok":true,"result":' + output + '}\n')
        return 0
    except (ValueError, TypeError, RecursionError, SqlglotError):
        sys.stdout.write('{"v":1,"ok":true,"result":{"error":"invalid_migration_request"}}\n')
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
