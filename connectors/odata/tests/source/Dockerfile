FROM datacube-api:local
USER 0:0
WORKDIR /source
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY server.cjs ./
USER 10001:10001
ENTRYPOINT ["node","/source/server.cjs"]
