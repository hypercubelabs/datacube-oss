# Dispatcher runtime: bases and wheels already approved on ADR-03, no matter spike code.
ARG PYTHON_IMAGE=python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49
ARG NODE_IMAGE=node@sha256:1e2a191da7ef812346099744c3eabe9206ad21fdde53e9c2f5d2eaa76aeb60e0
FROM ghcr.io/ggml-org/whisper.cpp@sha256:9aed528c9436a6bc1cf18d9656e06f1c710bc8b3b8ef00c365dc793166d6d5e7 AS media-build
USER root
COPY adapters/engines/media-extraction/ /opt/media-build/
# The current mirror replaces versions of the compiler. The signed clipping also fixes the transitive dependencies of the extractor.
RUN sed -i -E "s,http://(archive|security)\.ubuntu\.com/ubuntu/?,https://snapshot.ubuntu.com/ubuntu/20261123T000000Z/,g" /etc/apt/sources.list \
 && apt-get update --error-on=any \
 && apt-get install -y --no-install-recommends 'g++=4:11.2.0-1ubuntu1' 'g++-11=11.4.0-1ubuntu1~22.04.3' 'libstdc++-11-dev=11.4.0-1ubuntu1~22.04.3' \
 && mkdir -p /work \
 && bash /opt/media-build/compile-portable.sh \
 && python3 -I /opt/media-build/install_native_packages.py /opt/media-build/native-lock.json \
 && python3 -I /opt/media-build/install_bundle.py --wheels /opt/media-build/wheels.lock.json --native /opt/media-build/native-lock.json --whisper /work/build/bin/whisper-cli --output /opt/media-dist --expect "$(python3 -c 'import json; print(json.load(open("/opt/media-build/adapter.json"))["runtime"]["libs"]["treeDigest"])')"
FROM ${PYTHON_IMAGE} AS semantic-build
COPY adapters/engines/semantic-embedding/ /opt/semantic-build/
RUN python3 -I /opt/semantic-build/install_bundle.py --model /opt/semantic-build/model-lock.json --wheels /opt/semantic-build/wheels.lock.json --output /opt/semantic-dist --expect "sha256:417b5151d1cbae03cde6d641db40e3f8034ee44bbe5f9fd88ea9f1227f737e56"
# Platform maneuvers: `npm ci` only runs again when a package.json or package-lock.json changes (the same technique as platform/Dockerfile).
FROM ${NODE_IMAGE} AS manifests
COPY platform/ /src/
RUN cd /src && find . -path ./node_modules -prune -o \( -name package.json -o -name package-lock.json \) -type f -print \
    | while read -r file; do mkdir -p "/out/$(dirname "$file")" && cp "$file" "/out/$file"; done
FROM ${NODE_IMAGE} AS deps
WORKDIR /repo/platform
COPY --from=manifests /out/ ./
RUN --mount=type=cache,target=/root/.npm,sharing=locked npm ci --omit=dev --ignore-scripts --no-audit --no-fund --prefer-offline
FROM ${PYTHON_IMAGE}
# Python libraries first, only with the lock and adapter.json they read: changing code into adapters/, workers/ or platform/ does not download
# them and installs them again (it was the slowest part of each `up`). COPY adapters/ below brings the same files, with the same content.
COPY adapters/engines/iceberg-publisher/requirements.lock /repo/adapters/engines/iceberg-publisher/requirements.lock
COPY adapters/engines/duckdb/install_libs.py adapters/engines/duckdb/requirements.lock adapters/engines/duckdb/adapter.json /repo/adapters/engines/duckdb/
COPY adapters/engines/migration-sql/adapter.json /repo/adapters/engines/migration-sql/adapter.json
COPY adapters/runtimes/python-3.12-migration/requirements.lock /repo/adapters/runtimes/python-3.12-migration/requirements.lock
COPY adapters/apps/apps-python/adapter.json /repo/adapters/apps/apps-python/adapter.json
COPY adapters/runtimes/apps-python-3.12/requirements.lock /repo/adapters/runtimes/apps-python-3.12/requirements.lock
COPY adapters/engines/python-data/adapter.json /repo/adapters/engines/python-data/adapter.json
COPY adapters/runtimes/python-3.12-data/requirements.lock /repo/adapters/runtimes/python-3.12-data/requirements.lock
COPY adapters/engines/python-data-v2/adapter.json /repo/adapters/engines/python-data-v2/adapter.json
COPY adapters/engines/python-ml/adapter.json /repo/adapters/engines/python-ml/adapter.json
COPY adapters/runtimes/python-3.12-data-v2/requirements.lock /repo/adapters/runtimes/python-3.12-data-v2/requirements.lock
COPY adapters/runtimes/python-3.12-ml/requirements.lock /repo/adapters/runtimes/python-3.12-ml/requirements.lock
RUN pip install --no-cache-dir --require-hashes --only-binary=:all: --no-deps --target /opt/pydeps -r /repo/adapters/engines/iceberg-publisher/requirements.lock \
 && python -I /repo/adapters/engines/duckdb/install_libs.py /repo/adapters/engines/duckdb/requirements.lock /opt/duckdb-dist --expect "$(python -c 'import json; print(json.load(open("/repo/adapters/engines/duckdb/adapter.json"))["runtime"]["libs"]["treeDigest"])')" \
 && python -I /repo/adapters/engines/duckdb/install_libs.py /repo/adapters/runtimes/python-3.12-data/requirements.lock /opt/python-data-dist --expect "$(python -c 'import json; print(json.load(open("/repo/adapters/engines/python-data/adapter.json"))["runtime"]["libs"]["treeDigest"])')" \
 && python -I /repo/adapters/engines/duckdb/install_libs.py /repo/adapters/runtimes/python-3.12-data-v2/requirements.lock /opt/python-data-v2-dist --expect "$(python -c 'import json; print(json.load(open("/repo/adapters/engines/python-data-v2/adapter.json"))["runtime"]["libs"]["treeDigest"])')" \
 && python -I /repo/adapters/engines/duckdb/install_libs.py /repo/adapters/runtimes/python-3.12-ml/requirements.lock /opt/python-ml-dist --expect "$(python -c 'import json; print(json.load(open("/repo/adapters/engines/python-ml/adapter.json"))["runtime"]["libs"]["treeDigest"])')" \
 && python -I /repo/adapters/engines/duckdb/install_libs.py /repo/adapters/runtimes/python-3.12-migration/requirements.lock /opt/migration-dist --expect "$(python -c 'import json; print(json.load(open("/repo/adapters/engines/migration-sql/adapter.json"))["runtime"]["libs"]["treeDigest"])')" \
 && python -I /repo/adapters/engines/duckdb/install_libs.py /repo/adapters/runtimes/apps-python-3.12/requirements.lock /opt/apps-python-dist --expect "$(python -c 'import json; print(json.load(open("/repo/adapters/apps/apps-python/adapter.json"))["runtime"]["libs"]["treeDigest"])')" \
 && mkdir -p /runtime/python && chmod 755 /runtime/python
COPY adapters/engines/duckdb-preview/requirements.lock adapters/engines/duckdb-preview/adapter.json /repo/adapters/engines/duckdb-preview/
RUN python -I /repo/adapters/engines/duckdb/install_libs.py /repo/adapters/engines/duckdb-preview/requirements.lock /opt/duckdb-preview-dist --expect "$(python -c 'import json; print(json.load(open("/repo/adapters/engines/duckdb-preview/adapter.json"))["runtime"]["libs"]["treeDigest"])')"
COPY --from=media-build /opt/media-dist /opt/media-dist
COPY --from=semantic-build /opt/semantic-dist /opt/semantic-dist
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
# Platform dependencies (only change with a package.json) in one layer; the code, which always changes, in small layers later.
COPY --from=deps /repo/platform /repo/platform
COPY platform/ /repo/platform/
COPY adapters/ /repo/adapters/
COPY workers/ /repo/workers/
ENV DATACUBE_PYDEPS=/opt/pydeps PYTHONDONTWRITEBYTECODE=1
WORKDIR /repo
USER 1000:1000
CMD ["node", "workers/dispatcher/src/main.ts"]
