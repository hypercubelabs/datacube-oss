"""Prepare the pinned PySpark schema client and Kafka wheel without a package build."""
import hashlib
import io
import pathlib
import sys
import tarfile
import urllib.request

VERSION = "4.1.1"
ROOT = f"pyspark_client-{VERSION}"
SOURCE = (
    "https://files.pythonhosted.org/packages/41/b0/fde39357666529049f2f71235d7126c7b2d5b4c5e20c072dccf845e9a09d/"
    "pyspark_client-4.1.1.tar.gz",
    "23bd428d1f96c7196ae8ba29facca7eb56f66b3c380294385101ec8f1872a44a",
)
LEGAL = {
    "LICENSE": "b8ea0873b8410497804dbb19dac00ffa5017d2ab33582b9e7ce46692fa4a0da1",
    "NOTICE": "9346e8e0a1e21cb45ac792b75ca4d3adfd858bc57dd6627e47714c761e917a0d",
}
KAFKA_WHEEL = (
    "https://files.pythonhosted.org/packages/4a/db/694fd552295ed091e7418d02b6268ee36092d4c93211136c448fe061fe32/kafka_python-2.3.0-py2.py3-none-any.whl",
    "831ba6dff28144d0f1145c874d391f3ebb3c2c3e940cc78d74e83f0183497c98",
)
MAX_BYTES = 16 << 20


def checked(url, digest):
    with urllib.request.urlopen(url, timeout=30) as response:
        data = response.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("library digest mismatch")
    return data


def install(target):
    if target.exists() and any(target.iterdir()):
        raise ValueError("target must be empty")
    target.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(checked(*SOURCE)), mode="r:gz") as archive:
        for entry in archive:
            path = pathlib.PurePosixPath(entry.name)
            if path.parts[:2] != (ROOT, "pyspark"):
                continue
            if ".." in path.parts or not (entry.isfile() or entry.isdir()):
                raise ValueError("unsafe PySpark source path")
            if entry.isfile():
                destination = target.joinpath(*path.parts[1:])
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(archive.extractfile(entry).read())
    for name, digest in LEGAL.items():
        url = f"https://raw.githubusercontent.com/apache/spark/v{VERSION}/{name}"
        (target / f"pyspark-{name}").write_bytes(checked(url, digest))

    (target / KAFKA_WHEEL[0].rsplit("/", 1)[-1]).write_bytes(checked(*KAFKA_WHEEL))


if __name__ == "__main__":
    install(pathlib.Path(sys.argv[1]))
