# Imagem da API Datacube (perfil compacto). Contexto de build: esta pasta (platform/).
# Node 24.24.0 (bookworm-slim) fixado por digest, o mesmo de distribution/lock/images.lock.json
# (um teste em distribution/test confere os dois). Sem etapa de compilação: o Node 24 executa o TypeScript direto.
ARG NODE_IMAGE=node@sha256:1e2a191da7ef812346099744c3eabe9206ad21fdde53e9c2f5d2eaa76aeb60e0

# Etapa 0: só os manifestos (package.json e package-lock.json de cada workspace). Esta etapa roda a cada mudança de código, mas o resultado
# só muda quando um manifesto muda; o BuildKit compara o conteúdo, então o `npm ci` abaixo fica em cache numa atualização comum.
FROM ${NODE_IMAGE} AS manifests
COPY . /src
RUN cd /src && find . -path ./node_modules -prune -o \( -name package.json -o -name package-lock.json \) -type f -print \
    | while read -r file; do mkdir -p "/out/$(dirname "$file")" && cp "$file" "/out/$file"; done

# Etapa 1: dependências de produção. Fica fora da imagem final (cache do npm, ferramentas de build). O cache do npm fica num cache mount do
# BuildKit, que sobrevive entre builds sem entrar em camada nenhuma: quando um manifesto muda, só os pacotes novos são baixados.
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY --from=manifests /out/ ./
RUN --mount=type=cache,target=/root/.npm,sharing=locked npm ci --omit=dev --ignore-scripts --no-audit --no-fund --prefer-offline

# Etapa 2: só o necessário para executar. Arquivos pertencem ao root e são somente leitura para o usuário
# da aplicação; a execução usa rootfs somente leitura (o Compose monta /tmp como tmpfs).
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
# Pasta do volume `storage_client` (credencial do publisher do Polaris, gravada pelo storage-init e lida pela API): o Docker copia o dono
# daqui para o volume nomeado vazio, então o usuário node consegue gravar nele. O mesmo vale para `restore` (portão de tráfego da instalação
# restaurada, DAT-35): a ferramenta de restore o grava e a API o lê.
RUN mkdir -p /var/lib/datacube/storage-client /var/lib/datacube/restore && chown node:node /var/lib/datacube/storage-client /var/lib/datacube/restore && chmod 0750 /var/lib/datacube/storage-client && chmod 0755 /var/lib/datacube/restore
RUN mkdir -p /var/lib/datacube/maps && chown node:node /var/lib/datacube/maps && chmod 0750 /var/lib/datacube/maps
# Duas camadas: primeiro as dependências (node_modules e manifestos, só mudam com um package.json), depois o código (poucos MB).
# Mudança só de código regrava apenas a segunda; no Docker Desktop do Windows copiar e gravar o node_modules de novo custava minutos.
COPY --from=build /app /app
COPY . /app
WORKDIR /app/api
USER node
EXPOSE 8080
CMD ["node", "src/server.ts"]
