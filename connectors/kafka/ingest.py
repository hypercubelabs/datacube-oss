"""Read a bounded, committed Kafka batch with one checkpoint per partition."""

import base64
import datetime
import json
import re
import time

from kafka import KafkaConsumer, TopicPartition
from pyspark.sql.types import BinaryType, LongType, StringType, StructField, StructType, TimestampType

TOPIC = re.compile(r"[A-Za-z0-9._-]{1,249}")
OFFSET = re.compile(r"0|[1-9][0-9]{0,18}")
MAX_PARTITIONS = 128
MAX_RECORDS = 500
MAX_BYTES = 384 * 1024


def encoded_headers(headers):
    return json.dumps([
        [name, None if value is None else base64.b64encode(value).decode("ascii")]
        for name, value in headers
    ], ensure_ascii=False, separators=(",", ":"))


def checkpoint(offset, topic, partitions):
    if not offset:
        return {}
    if set(offset) != {"topic", "partitions"} or offset["topic"] != topic or not isinstance(offset["partitions"], dict):
        raise ValueError("kafka_checkpoint_invalid")
    names = {str(part.partition): part for part in partitions}
    result = {}
    for name, value in offset["partitions"].items():
        if name not in names or not isinstance(value, str) or not OFFSET.fullmatch(value):
            raise ValueError("kafka_checkpoint_invalid")
        result[names[name]] = int(value)
    return result


class LakeflowConnect:
    def __init__(self, options):
        self.topic = options["topic"]
        if not TOPIC.fullmatch(self.topic) or self.topic in (".", "..") or self.topic.startswith("__"):
            raise ValueError("kafka_topic_invalid")
        self.options = options

    def _consumer(self):
        return KafkaConsumer(
            bootstrap_servers=[self.options["__broker"]],
            group_id=None,
            enable_auto_commit=False,
            auto_offset_reset="none",
            allow_auto_create_topics=False,
            isolation_level="read_committed",
            security_protocol=self.options["__security_protocol"],
            sasl_mechanism=self.options.get("sasl_mechanism", "PLAIN"),
            sasl_plain_username=self.options.get("username"),
            sasl_plain_password=self.options.get("password"),
            socket_options=[],
            request_timeout_ms=15000,
            api_version_auto_timeout_ms=10000,
            fetch_max_bytes=MAX_BYTES,
            max_partition_fetch_bytes=MAX_BYTES,
            max_poll_records=MAX_RECORDS,
            retry_backoff_ms=200,
        )

    def _partitions(self, consumer):
        ids = consumer.partitions_for_topic(self.topic)
        if not ids or len(ids) > MAX_PARTITIONS:
            raise ValueError("kafka_partitions_invalid")
        return [TopicPartition(self.topic, index) for index in sorted(ids)]

    def list_tables(self):
        consumer = self._consumer()
        try:
            self._partitions(consumer)
            return [self.topic]
        finally:
            consumer.close(autocommit=False)

    def get_table_schema(self, _name, options):
        if options.get("starting_offsets", "latest") not in ("earliest", "latest"):
            raise ValueError("kafka_starting_offsets_invalid")
        return StructType([
            StructField("topic", StringType(), False),
            StructField("partition", LongType(), False),
            StructField("offset", LongType(), False),
            StructField("timestamp", TimestampType(), True),
            StructField("key", BinaryType(), True),
            StructField("value", BinaryType(), True),
            StructField("headers_json", StringType(), False),
        ])

    def read_table_metadata(self, _name, _options):
        return {"ingestion_type": "append", "primary_keys": ["topic", "partition", "offset"], "cursor_field": "offset"}

    def read_table(self, name, offset, options):
        if name != self.topic:
            raise ValueError("kafka_topic_invalid")
        consumer = self._consumer()
        try:
            partitions = self._partitions(consumer)
            saved = checkpoint(offset, self.topic, partitions)
            earliest = consumer.beginning_offsets(partitions)
            latest = consumer.end_offsets(partitions)
            start_at_end = not offset and options.get("starting_offsets", "latest") == "latest"
            positions = {}
            for part in partitions:
                start = saved.get(part, latest[part] if start_at_end else earliest[part])
                if not earliest[part] <= start <= latest[part]:
                    raise ValueError("kafka_offset_out_of_range")
                positions[part] = start
            consumer.assign(partitions)
            for part, start in positions.items():
                consumer.seek(part, start)
            rows = self._poll(consumer, positions, latest)
            return rows, {"topic": self.topic, "partitions": {
                str(part.partition): str(positions[part]) for part in partitions
            }}
        finally:
            consumer.close(autocommit=False)

    def _poll(self, consumer, positions, latest):
        rows = []
        size = 0
        deadline = time.monotonic() + 5
        while len(rows) < MAX_RECORDS and any(positions[part] < latest[part] for part in positions):
            timeout = int((deadline - time.monotonic()) * 1000)
            if timeout <= 0:
                break
            batches = consumer.poll(timeout_ms=timeout, max_records=MAX_RECORDS - len(rows))
            for part, records in sorted(batches.items()):
                for record in records:
                    if record.offset >= latest[part]:
                        break
                    if record.offset < positions[part]:
                        raise ValueError("kafka_offset_out_of_order")
                    headers = encoded_headers(record.headers or [])
                    payload = len(record.key or b"") + len(record.value or b"") + len(headers.encode("utf-8"))
                    if size + payload > MAX_BYTES:
                        if not rows:
                            raise ValueError("kafka_record_limit")
                        return rows
                    size += payload
                    stamp = record.timestamp
                    rows.append({
                        "topic": record.topic, "partition": record.partition, "offset": record.offset,
                        "timestamp": datetime.datetime.fromtimestamp(stamp / 1000, datetime.timezone.utc) if stamp is not None and stamp >= 0 else None,
                        "key": record.key, "value": record.value, "headers_json": headers,
                    })
                    positions[part] = record.offset + 1
            # poll may cross compacted records or transaction markers. Its positions
            # are safe only after handling the full response.
            for part in positions:
                position = consumer.position(part, timeout_ms=1000)
                if position is not None:
                    positions[part] = max(positions[part], min(position, latest[part]))
        return rows
