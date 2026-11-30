FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN npm install --global pnpm@10.32.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build:h5

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build --chown=node:node /app /app
RUN mkdir /data && chown node:node /data
ENV UNIREMOTE_HOST=0.0.0.0 UNIREMOTE_DATA=/data
USER node
EXPOSE 5373/tcp
VOLUME ["/data"]
CMD ["node", "--import", "tsx", "gateway/server.ts"]
