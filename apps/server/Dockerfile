# API(画面を含む)、worker、ops の共通の image。build の context は repository の root。
# AWS は ARM なので、--platform linux/arm64 でも build できる。

FROM node:24.24.0-alpine3.25@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base
WORKDIR /app

# 画面の build 結果は CPU に依存しないので、build する PC の CPU で作る
FROM --platform=$BUILDPLATFORM node:24.24.0-alpine3.25@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS web
WORKDIR /app
# source の変更で npm ci をやり直さないように、依存の定義を先に置く
COPY package.json package-lock.json .npmrc ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/contract/package.json packages/contract/
RUN --mount=type=cache,target=/root/.npm npm ci
COPY tsconfig.base.json ./
COPY packages/contract packages/contract
COPY apps/web apps/web
RUN npm run build

# server の実行に必要な依存だけ
FROM base AS deps
COPY package.json package-lock.json .npmrc ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/contract/package.json packages/contract/
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev -w @groupware-lab/server

FROM base
# openssl は自己署名証明書の作成に使う。package manager は実行に使わないので消す
# base の image より後に出た OS の脆弱性の修正も入れる
RUN apk upgrade --no-cache \
  && apk add --no-cache openssl \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
    /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
# 所有者は root のままにして、実行する user は書き込めないようにする
# node_modules の中の .ts は実行できないので、contract は symlink のまま使う
COPY --from=deps /app/node_modules node_modules
COPY apps/server apps/server
COPY packages/contract packages/contract
COPY --from=web /app/apps/web/dist web
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 WEB_DIST_DIR=/app/web
USER node
EXPOSE 3000
# worker と ops は、起動するときに command を指定する
CMD ["node", "apps/server/src/entry/api.ts"]
