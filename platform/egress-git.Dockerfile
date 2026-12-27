# Git porter: same barrier as Tess gateway, other instance and other list (DATACUBE_GIT_HOSTS). No npm, safe, database, API or third party dependencies.
# Base already fixed on the distribution lock. Maintains the relative path of the sources (main imports ./../../ai/router/src).
FROM node@sha256:1e2a191da7ef812346099744c3eabe9206ad21fdde53e9c2f5d2eaa76aeb60e0
WORKDIR /app
COPY ai/router/src/egress-health.sh ./
COPY ai/router/src/egress-proxy.ts ai/router/src/egress.ts ai/router/src/errors.ts ai/router/src/tls-hello.ts ./ai/router/src/
COPY api/src/git/egress.ts api/src/git/egress-main.ts ./api/src/git/
USER node
EXPOSE 8080
CMD ["node", "api/src/git/egress-main.ts"]
