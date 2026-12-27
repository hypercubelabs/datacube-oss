# Notification porter: same Tess gateway barrier, other instance and other list. No npm, safe, database, API or third party dependencies.
# Base already fixed on the distribution lock. Maintains the relative path of the sources (main import ../../ai/router/src).
FROM node@sha256:1e2a191da7ef812346099744c3eabe9206ad21fdde53e9c2f5d2eaa76aeb60e0
WORKDIR /app
COPY ai/router/src/egress-health.sh ./
COPY ai/router/src/egress-proxy.ts ai/router/src/egress.ts ai/router/src/errors.ts ai/router/src/tls-hello.ts ./ai/router/src/
COPY notifications/src/egress-main.ts ./notifications/src/
USER node
EXPOSE 8080
CMD ["node", "notifications/src/egress-main.ts"]
