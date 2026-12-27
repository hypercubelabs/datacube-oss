"""Read DICOMweb QIDO-RS tables and optional WADO-RS instance metadata."""

import base64
import datetime
import decimal
import json
import re
import urllib.parse
import urllib.request

from pyspark.sql.types import LongType, StringType, StructField, StructType

UID = re.compile(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*))+")
KEYS = {
    "studies": ("study_instance_uid",),
    "series": ("series_instance_uid", "study_instance_uid"),
    "instances": ("sop_instance_uid", "series_instance_uid", "study_instance_uid"),
}
TAGS = {"study_instance_uid": "0020000D", "series_instance_uid": "0020000E", "sop_instance_uid": "00080018"}
FIELDS = {
    "studies": {
        "patient_id": ("00100020", "text"),
        "patient_name": ("00100010", "name"),
        "study_date": ("00080020", "text"),
        "study_time": ("00080030", "text"),
        "accession_number": ("00080050", "text"),
        "study_description": ("00081030", "text"),
        "modalities_in_study": ("00080061", "json"),
        "number_of_study_related_series": ("00201206", "integer"),
        "number_of_study_related_instances": ("00201208", "integer"),
    },
    "series": {
        "study_date": ("00080020", "text"),
        "series_number": ("00200011", "integer"),
        "series_description": ("0008103E", "text"),
        "modality": ("00080060", "text"),
        "body_part_examined": ("00180015", "text"),
        "series_date": ("00080021", "text"),
    },
    "instances": {
        "sop_class_uid": ("00080016", "text"),
        "instance_number": ("00200013", "integer"),
        "study_date": ("00080020", "text"),
        "content_date": ("00080023", "text"),
        "content_time": ("00080033", "text"),
    },
}
MAX_REQUESTS = 120
MAX_BYTES = 8 << 20


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        raise ValueError("dicom_redirect_denied")


def reject_constant(_value):
    raise ValueError("dicom_json_invalid")


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("dicom_json_invalid")
        result[key] = value
    return result


def dicom_json(value):
    if isinstance(value, decimal.Decimal):
        return str(value)
    if isinstance(value, list):
        return "[" + ",".join(dicom_json(item) for item in value) + "]"
    if isinstance(value, dict):
        return "{" + ",".join(dicom_json(key) + ":" + dicom_json(item) for key, item in value.items()) + "}"
    return json.dumps(value, ensure_ascii=False, allow_nan=False)


def uid_of(dataset, tag):
    attribute = dataset.get(tag)
    values = attribute.get("Value") if isinstance(attribute, dict) and attribute.get("vr") == "UI" else None
    if not isinstance(values, list) or len(values) != 1 or not isinstance(values[0], str):
        raise ValueError("dicom_uid_invalid")
    uid = values[0]
    if len(uid) > 64 or not UID.fullmatch(uid):
        raise ValueError("dicom_uid_invalid")
    return uid


def field_of(dataset, tag, kind):
    attribute = dataset.get(tag)
    values = attribute.get("Value") if isinstance(attribute, dict) else None
    if not isinstance(values, list) or not values:
        return None
    first = values[0]
    if kind == "json":
        return dicom_json(values)
    if kind == "name":
        return first.get("Alphabetic") if isinstance(first, dict) and isinstance(first.get("Alphabetic"), str) else None
    if kind == "integer":
        value = str(first).strip()
        if re.fullmatch(r"[+-]?[0-9]{1,19}", value) and -(2**63) <= int(value) < 2**63:
            return int(value)
        return None
    return first if isinstance(first, str) else None


class LakeflowConnect:
    def __init__(self, options):
        self.root = options["base_url"].rstrip("/")
        parsed = urllib.parse.urlsplit(self.root)
        path = urllib.parse.unquote(parsed.path)
        if (parsed.scheme not in ("http", "https") or not parsed.hostname
                or parsed.username is not None or parsed.password is not None or parsed.query or parsed.fragment
                or "%" in path or "\\" in path or any(piece in (".", "..") for piece in path.split("/"))):
            raise ValueError("dicom_base_invalid")
        self.headers = {"Accept": "application/dicom+json", "Accept-Encoding": "identity"}
        token = options.get("token")
        username, password = options.get("username"), options.get("password")
        if bool(username) != bool(password) or token and username or username and ":" in username:
            raise ValueError("dicom_auth_invalid")
        if token:
            self.headers["Authorization"] = "Bearer " + token
        elif username:
            basic = base64.b64encode((username + ":" + password).encode("utf-8")).decode("ascii")
            self.headers["Authorization"] = "Basic " + basic
        self.opener = urllib.request.build_opener(NoRedirect())
        self.remaining_bytes = MAX_BYTES
        self.remaining_requests = MAX_REQUESTS
        self.probed = False

    def _get(self, path, query=()):
        if not self.remaining_requests:
            raise ValueError("dicom_requests_limit")
        self.remaining_requests -= 1
        encoded = urllib.parse.urlencode(query)
        url = self.root + path + ("?" + encoded if encoded else "")
        request = urllib.request.Request(url, headers=self.headers)
        with self.opener.open(request, timeout=15) as response:
            if response.status == 204:
                return []
            if (response.status != 200 or response.headers.get_content_type() not in ("application/dicom+json", "application/json")
                    or response.headers.get("Content-Encoding", "identity") != "identity"):
                raise ValueError("dicom_response_invalid")
            data = response.read(self.remaining_bytes + 1)
            self.remaining_bytes -= len(data)
            if self.remaining_bytes < 0:
                raise ValueError("dicom_response_limit")
        rows = json.loads(data, parse_float=decimal.Decimal, parse_constant=reject_constant, object_pairs_hook=unique_object)
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            raise ValueError("dicom_response_invalid")
        return rows

    def list_tables(self):
        if not self.probed:
            self._get("/studies", (("limit", 1),))
            self.probed = True
        return list(KEYS)

    def get_table_schema(self, name, _options):
        fields = [StructField(key, StringType(), False) for key in KEYS[name]]
        fields.extend(StructField(field, LongType() if kind == "integer" else StringType(), True)
                      for field, (_, kind) in FIELDS[name].items())
        return StructType(fields + [
            StructField("dicom_json", StringType(), False),
            StructField("metadata", StringType(), True),
        ])

    def read_table_metadata(self, name, _options):
        return {"primary_keys": [KEYS[name][0]], "ingestion_type": "snapshot"}

    def read_table(self, name, offset, options):
        if offset or name not in KEYS:
            raise ValueError("dicom_source_invalid")
        size = options.get("page_size", "100")
        if not re.fullmatch(r"[1-9][0-9]{0,2}", size) or int(size) > 200:
            raise ValueError("dicom_page_size_invalid")
        fetch_metadata = options.get("fetch_metadata", "false")
        if fetch_metadata not in ("true", "false") or fetch_metadata == "true" and name != "instances":
            raise ValueError("dicom_metadata_option_invalid")
        starting_date = options.get("starting_date")
        if starting_date:
            if not re.fullmatch(r"[0-9]{8}", starting_date):
                raise ValueError("dicom_starting_date_invalid")
            datetime.datetime.strptime(starting_date, "%Y%m%d")
        return self._rows(name, int(size), fetch_metadata == "true", starting_date), {}

    def _pages(self, path, size, filters, keys, attributes=()):
        offset = 0
        while True:
            query = [("limit", size), ("offset", offset), *filters]
            query.extend(("includefield", tag) for tag in [*(TAGS[key] for key in keys), *attributes])
            page = self._get(path, query)
            if not page:
                return
            if len(page) > size:
                raise ValueError("dicom_page_invalid")
            yield from page
            offset += len(page)

    def _rows(self, name, size, fetch_metadata, starting_date):
        keys = KEYS[name]
        seen = set()
        attributes = [tag for tag, _ in FIELDS[name].values()]
        filters = [("StudyDate", starting_date + "-")] if starting_date else []
        if starting_date and name != "studies":
            parents = (uid_of(row, TAGS["study_instance_uid"]) for row in self._pages("/studies", size, filters, KEYS["studies"]))
            pages = ((parent, self._pages("/studies/" + parent + "/" + name, size, [], keys, attributes)) for parent in parents)
        else:
            pages = [(None, self._pages("/" + name, size, filters, keys, attributes))]
        for study, rows in pages:
            for dataset in rows:
                row = {key: uid_of(dataset, TAGS[key]) for key in keys}
                if (study and row["study_instance_uid"] != study) or row[keys[0]] in seen:
                    raise ValueError("dicom_pagination_invalid")
                seen.add(row[keys[0]])
                row.update({field: field_of(dataset, tag, kind) for field, (tag, kind) in FIELDS[name].items()})
                row["dicom_json"] = dicom_json(dataset)
                row["metadata"] = None
                if fetch_metadata:
                    path = "/studies/{study_instance_uid}/series/{series_instance_uid}/instances/{sop_instance_uid}/metadata".format(**row)
                    metadata = self._get(path)
                    if len(metadata) != 1 or any(uid_of(metadata[0], TAGS[key]) != row[key] for key in keys):
                        raise ValueError("dicom_metadata_invalid")
                    row["metadata"] = dicom_json(metadata[0])
                yield row
