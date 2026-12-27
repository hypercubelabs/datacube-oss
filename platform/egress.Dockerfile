# Doorman without npm, safe, database, API or third party dependencies. Base already fixed on the distribution lock.
FROM node@sha256:1e2a191da7ef812346099744c3eabe9206ad21fdde53e9c2f5d2eaa76aeb60e0
WORKDIR /app
COPY ai/router/src/egress-main.ts ai/router/src/egress-proxy.ts ai/router/src/egress-ingress.ts ai/router/src/egress-health.sh ai/router/src/egress.ts ai/router/src/errors.ts ai/router/src/tls-hello.ts ./
USER node
EXPOSE 8080 8081 8082
CMD ["node", "egress-main.ts"]
