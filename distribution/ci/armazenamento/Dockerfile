# Imagem de TESTE do job armazenamento.yml (nunca vai para o produto): Python 3.12.11 (a do ADR-03) com as rodas do lock do adaptador
# instaladas com hash, mais o binário do Node 24.24.0 copiado da imagem da trava (ambos Debian bookworm). Roda na rede interna do Compose
# para exercitar o código TypeScript (platform/storage) e o adaptador Python contra o Polaris e o SeaweedFS de verdade.
# Contexto do build: adapters/engines/iceberg-publisher (os locks de dependências); o contexto nomeado `duckdb` é adapters/engines/duckdb (docker build --build-context).
ARG PYTHON_IMAGE=python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49
ARG NODE_IMAGE=node@sha256:1e2a191da7ef812346099744c3eabe9206ad21fdde53e9c2f5d2eaa76aeb60e0
FROM ${NODE_IMAGE} AS node

FROM ${PYTHON_IMAGE}
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY requirements.lock requirements-test.lock /opt/lock/
RUN pip install --no-cache-dir --require-hashes --only-binary=:all: --no-deps --target /opt/pydeps -r /opt/lock/requirements.lock \
 && pip install --no-cache-dir --require-hashes --only-binary=:all: --no-deps --target /opt/testdeps -r /opt/lock/requirements-test.lock
# DAT-39: a roda do DuckDB do lock (hash conferido pelo pip e pelo instalador) em /opt/datacube-libs, onde o duckdb_worker.py a procura. O treeDigest vem do adapter.json.
ARG DUCKDB_TREE
COPY --from=duckdb requirements.lock install_libs.py /opt/duckdb/
RUN python -I /opt/duckdb/install_libs.py /opt/duckdb/requirements.lock /opt/datacube-libs --expect "${DUCKDB_TREE}"
ENV PYTHONDONTWRITEBYTECODE=1
