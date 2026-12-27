# Only the active frontend dist enters the final image; compact lock bases.
# npm ci is cached while package-lock.json does not change; the npm cache (BuildKit mount cache) avoids downloading everything again when it changes.
ARG NODE_IMAGE=node@sha256:1e2a191da7ef812346099744c3eabe9206ad21fdde53e9c2f5d2eaa76aeb60e0
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03
FROM ${NODE_IMAGE} AS frontend
WORKDIR /source/frontend
COPY frontend/package*.json ./
RUN --mount=type=cache,target=/root/.npm,sharing=locked npm ci --ignore-scripts --no-audit --no-fund --prefer-offline
COPY frontend/index.html frontend/vite.config.js ./
COPY frontend/src/ ./src/
COPY frontend/public/auth-assets/auth.css ./public/auth-assets/auth.css
COPY frontend/public/auth-assets/theme.js frontend/public/auth-assets/auth-i18n.js frontend/public/auth-assets/auth-login.js ./public/auth-assets/
COPY frontend/src/styles/tokens.css frontend/src/styles/brand.css ./public/auth-assets/
COPY frontend/src/assets/brand/logo-light.svg frontend/src/assets/brand/logo-dark.svg ./public/auth-assets/
COPY frontend/public/favicon.svg ./public/favicon.svg
COPY frontend/public/vendor/ ./public/vendor/
COPY frontend/public/ingestion/ ./public/ingestion/
COPY frontend/public/maps/ ./public/maps/
COPY frontend/public/assets/ ./public/assets/
COPY frontend/public/agents/ ./public/agents/
COPY frontend/public/ai-gateway/ ./public/ai-gateway/
COPY frontend/public/fonts/instrument-sans-latin.woff2 frontend/public/fonts/instrument-sans-latin-ext.woff2 frontend/public/fonts/jetbrains-mono-latin.woff2 frontend/public/fonts/jetbrains-mono-latin-ext.woff2 ./public/fonts/
COPY frontend/public/fonts/InstrumentSans-OFL.txt frontend/public/fonts/JetBrainsMono-OFL.txt frontend/public/fonts/LICENSE.md ./public/fonts/
RUN npm run build
FROM ${NODE_IMAGE} AS basemap
COPY distribution/maps/ /prepare/
RUN node /prepare/prepare.mjs /maps
# Dev mode (compose/dev.yaml): Only nginx and basemap; the screen is built on the computer (cli/tela.mjs) and mounted on /usr/share/nginx/html.
FROM ${NGINX_IMAGE} AS gateway-dev
COPY --from=basemap --chown=101:101 /maps/ /usr/share/nginx/html/maps/
USER 101:101
FROM ${NGINX_IMAGE}
COPY --from=frontend --chown=101:101 /source/frontend/dist/ /usr/share/nginx/html/
COPY --from=basemap --chown=101:101 /maps/ /usr/share/nginx/html/maps/
USER 101:101
