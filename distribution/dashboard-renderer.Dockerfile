# Chromium and its libraries fixed by the multi-arquitetura index in distribution/lock/images.lock.json.
FROM mcr.microsoft.com/playwright@sha256:2f05f8a734509a7b3f26a912639488ee08f58a7b292d14d62271bcff9038768f
RUN set -eu; chrome="$(find /ms-playwright -type f -name chrome-headless-shell -print -quit)"; \
    test -n "$chrome"; ln -s "$chrome" /usr/local/bin/datacube-chromium; \
    install -d -o 1000 -g 1000 -m 0700 /renderer
COPY workers/dashboard-renderer/render.mjs workers/dashboard-renderer/server.mjs /app/
ENV HOME=/tmp
USER 1000:1000
CMD ["node", "/app/server.mjs"]
