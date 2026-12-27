# Extensão opt-in da imagem dispatcher construída desta mesma revisão.
ARG DATABASE_BASE_IMAGE=datacube-dispatcher:local
FROM ${DATABASE_BASE_IMAGE}
USER 0:0
COPY connectors/database /repo/connectors/database
RUN python /repo/adapters/engines/database-python/install_libs.py /opt/database-dist
RUN python /repo/adapters/engines/custom-python/install_libs.py /opt/custom-dist
USER 1000:1000
