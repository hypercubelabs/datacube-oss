"""Parse UTF-8 HL7 v2 messages and batches landed in a managed volume."""

import json
import re

SEGMENT_NAME = re.compile(r"[A-Z][A-Z0-9]{2}")
BATCH_SEGMENTS = {"FHS", "BHS", "BTS", "FTS"}
MAX_SEGMENTS = 50_000


def segments(data):
    # Keep the encoded segment verbatim, including HL7 escape sequences.
    try:
        wire = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ValueError("hl7_encoding_invalid") from None
    if any(ord(char) < 32 and char not in "\r\n" for char in wire):
        raise ValueError("hl7_control_character_invalid")

    message = 0
    position = 0
    delimiter = None
    message_id = None
    segment_count = 0
    for line in re.split(r"\r\n|\r|\n", wire):
        if not line:
            continue
        segment_count += 1
        if segment_count > MAX_SEGMENTS:
            raise ValueError("hl7_segments_limit")
        name = line[:3]
        if not SEGMENT_NAME.fullmatch(name):
            raise ValueError("hl7_segment_invalid")
        if name in BATCH_SEGMENTS:
            delimiter = None
            continue
        if name == "MSH":
            separator = line[3:4]
            if not separator or separator.isalnum() or separator.isspace():
                raise ValueError("hl7_separator_invalid")
            fields = line.split(separator)
            if len(fields) < 12 or not fields[9] or not re.fullmatch(r"2(?:\.[0-9]+){1,2}", fields[11]):
                raise ValueError("hl7_header_invalid")
            if len(fields[1]) not in (4, 5) or len(set(fields[1])) != len(fields[1]):
                raise ValueError("hl7_encoding_characters_invalid")
            delimiter = separator
            message += 1
            position = 0
            message_id = fields[9]
        if delimiter is None or line[3:4] != delimiter:
            raise ValueError("hl7_message_invalid")
        position += 1
        yield name, message, message_id, position, line
    if not message:
        raise ValueError("hl7_message_missing")

class LakeflowConnect:
    def __init__(self, _options):
        self.files = json.loads(read_file("hl7-manifest"))

    def list_tables(self):
        return ["segments", "MSH", "PID", "PV1", "OBR", "OBX", "ORC", "DG1", "AL1", "NTE"]

    def get_table_schema(self, _name, _options):
        from pyspark.sql.types import IntegerType, StringType, StructField, StructType

        return StructType([
            StructField("source_path", StringType(), False),
            StructField("file_revision", IntegerType(), False),
            StructField("message_index", IntegerType(), False),
            StructField("message_control_id", StringType(), False),
            StructField("segment_index", IntegerType(), False),
            StructField("segment_type", StringType(), False),
            StructField("segment", StringType(), False),
        ])

    def read_table_metadata(self, _name, _options):
        return {"ingestion_type": "append", "cursor_field": "file_revision"}

    def read_table(self, name, offset, _options):
        if self.files:
            last = self.files[-1]
            offset = {"revision": last["arrival"], "path": last["path"]}
        return self._rows(name), offset

    def _rows(self, table):
        for index, file in enumerate(self.files):
            for name, message, identifier, position, raw in segments(read_file(f"hl7-{index}")):
                if table != "segments" and table != name:
                    continue
                yield {
                    "source_path": file["path"],
                    "file_revision": file["arrival"],
                    "message_index": message,
                    "message_control_id": identifier,
                    "segment_index": position,
                    "segment_type": name,
                    "segment": raw,
                }
