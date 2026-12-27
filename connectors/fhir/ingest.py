"""FHIR R4 search resources through the Datacube HTTP proxy."""
import datetime
import decimal
import json
import re
import urllib.parse
import urllib.request

from pyspark.sql.types import StringType, StructField, StructType, TimestampType

RESOURCE_TYPE = re.compile(r"[A-Z][A-Za-z0-9]{0,63}")
FHIR_ID = re.compile(r"[A-Za-z0-9.-]{1,64}")
MAX_BYTES = 16 << 20
MAX_PAGES = 120
MAX_ROWS = 100_000



def json_number_invalid(_value):
    raise ValueError("fhir_json_invalid")


def unique_object(items):
    output = {}
    for key, value in items:
        if key in output:
            raise ValueError("fhir_json_invalid")
        output[key] = value
    return output


def resource_json(value):
    # Preserve all significant digits and scale in quantities and other FHIR decimals.
    if isinstance(value, decimal.Decimal):
        return str(value)
    if isinstance(value, list):
        return "[" + ",".join(resource_json(item) for item in value) + "]"
    if isinstance(value, dict):
        return "{" + ",".join(resource_json(key) + ":" + resource_json(item) for key, item in value.items()) + "}"
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        raise ValueError("fhir_redirect_denied")


class LakeflowConnect:
    def __init__(self, options):
        self.root = options["base_url"].rstrip("/")
        parsed = urllib.parse.urlsplit(self.root)
        if (parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username is not None
                or parsed.password is not None or parsed.query or parsed.fragment):
            raise ValueError("fhir_base_invalid")
        self.origin = self._origin(parsed)
        self.prefix = urllib.parse.unquote(parsed.path)
        if "%" in self.prefix or "\\" in self.prefix or any(part in (".", "..") for part in self.prefix.split("/")):
            raise ValueError("fhir_base_invalid")
        self.headers = {"Accept": "application/fhir+json", "Accept-Encoding": "identity"}
        token = options.get("bearer_token")
        if token:
            self.headers["Authorization"] = "Bearer " + token
        self.opener = urllib.request.build_opener(NoRedirect())
        self.bytes_read = 0
        self.types = None

    @staticmethod
    def _origin(parsed):
        return parsed.scheme, parsed.hostname, parsed.port or (443 if parsed.scheme == "https" else 80)

    def _get(self, url):
        parsed = urllib.parse.urlsplit(url)
        decoded = urllib.parse.unquote(parsed.path)
        if (self._origin(parsed) != self.origin or parsed.username is not None or parsed.password is not None
                or parsed.fragment or decoded != self.prefix and not decoded.startswith(self.prefix + "/")
                or "%" in decoded or "\\" in decoded or any(part in (".", "..") for part in decoded.split("/"))):
            raise ValueError("fhir_destination_denied")
        request = urllib.request.Request(url, headers=self.headers)
        with self.opener.open(request, timeout=15) as response:
            if (response.status != 200 or response.headers.get_content_type() not in ("application/fhir+json", "application/json")
                    or response.headers.get("Content-Encoding", "identity") != "identity"):
                raise ValueError("fhir_response_invalid")
            data = response.read(MAX_BYTES - self.bytes_read + 1)
            self.bytes_read += len(data)
            if self.bytes_read > MAX_BYTES:
                raise ValueError("fhir_response_limit")
        value = json.loads(data, parse_float=decimal.Decimal, parse_constant=json_number_invalid, object_pairs_hook=unique_object)
        if not isinstance(value, dict):
            raise ValueError("fhir_response_invalid")
        return value

    def list_tables(self):
        if self.types is not None:
            return self.types
        capability = self._get(self.root + "/metadata")
        if capability.get("resourceType") != "CapabilityStatement" or capability.get("fhirVersion") != "4.0.1":
            raise ValueError("fhir_version_unsupported")
        supported = set()
        for server in capability.get("rest", []):
            if server.get("mode") != "server":
                continue
            for resource in server.get("resource", []):
                name = resource.get("type")
                if isinstance(name, str) and RESOURCE_TYPE.fullmatch(name) and any(
                    interaction.get("code") == "search-type" for interaction in resource.get("interaction", [])
                ):
                    supported.add(name)
        self.types = sorted(supported)
        return self.types

    def get_table_schema(self, table_name, table_options):
        return StructType([
            StructField("resource_id", StringType(), False),
            StructField("resource_type", StringType(), False),
            StructField("version_id", StringType(), True),
            StructField("last_updated", TimestampType(), True),
            StructField("resource_json", StringType(), False),
        ])

    def read_table_metadata(self, table_name, table_options):
        return {"primary_keys": ["resource_id"], "cursor_field": None, "ingestion_type": "snapshot"}

    def read_table(self, table_name, start_offset, table_options):
        if table_name not in self.list_tables() or start_offset:
            raise ValueError("fhir_source_invalid")
        requested = table_options.get("page_size", "200")
        if not re.fullmatch(r"[1-9][0-9]{0,2}", requested) or not 1 <= int(requested) <= 200:
            raise ValueError("fhir_page_size_invalid")
        return self._rows(table_name, int(requested)), {}

    def _rows(self, table_name, page_size):
        url = self.root + "/" + table_name + "?_count=" + str(page_size)
        visited, ids = set(), set()
        for _ in range(MAX_PAGES):
            parsed = urllib.parse.urlsplit(url)
            marker = (urllib.parse.unquote(parsed.path), tuple(sorted(urllib.parse.parse_qsl(parsed.query, keep_blank_values=True))))
            if marker in visited:
                raise ValueError("fhir_pagination_loop")
            visited.add(marker)
            bundle = self._get(url)
            if bundle.get("resourceType") != "Bundle" or bundle.get("type") != "searchset":
                raise ValueError("fhir_bundle_invalid")
            for entry in bundle.get("entry", []):
                mode = (entry.get("search") or {}).get("mode")
                if mode in ("include", "outcome"):
                    continue
                if mode not in (None, "match"):
                    raise ValueError("fhir_entry_invalid")
                resource = entry.get("resource")
                if not isinstance(resource, dict) or resource.get("resourceType") != table_name:
                    raise ValueError("fhir_resource_invalid")
                resource_id = resource.get("id")
                if not isinstance(resource_id, str) or not FHIR_ID.fullmatch(resource_id) or resource_id in ids:
                    raise ValueError("fhir_id_invalid")
                ids.add(resource_id)
                if len(ids) > MAX_ROWS:
                    raise ValueError("fhir_rows_limit")
                meta = resource.get("meta") or {}
                updated = meta.get("lastUpdated")
                stamp = datetime.datetime.fromisoformat(updated.replace("Z", "+00:00")) if updated else None
                if stamp and stamp.tzinfo is None:
                    raise ValueError("fhir_timestamp_invalid")
                yield {
                    "resource_id": resource_id,
                    "resource_type": table_name,
                    "version_id": meta.get("versionId"),
                    "last_updated": stamp.astimezone(datetime.timezone.utc) if stamp else None,
                    "resource_json": resource_json(resource),
                }
            links = [link.get("url") for link in bundle.get("link", []) if link.get("relation") == "next"]
            if not links:
                return
            if len(links) != 1 or not isinstance(links[0], str) or not links[0]:
                raise ValueError("fhir_next_invalid")
            url = urllib.parse.urljoin(url, links[0])
        raise ValueError("fhir_pages_limit")
