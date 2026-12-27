# Engine fixed; only local templates replace the presentation. Banco/chaves are in the existing volume.
FROM ghcr.io/dexidp/dex@sha256:65b72ca0f4b0bf6d4ada84ec21da8851782563404ac7b8f926923d27ceced9ab
COPY --chown=root:root idp/templates/ /srv/dex/web/templates/
USER 1001:1001
