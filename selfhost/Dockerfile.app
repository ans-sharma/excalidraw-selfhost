# Builds the Excalidraw app configured for self-hosting, served by nginx.
# Build context: repository root. Extra context "selfhost": this folder.
FROM node:24 AS build

WORKDIR /opt/node_app

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

COPY . .

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile \
    --store-dir /pnpm/store --package-import-method copy \
    --config.fetch-timeout=600000

ARG PUBLIC_URL
ARG NODE_ENV=production

# Variables in the environment take precedence over .env.production
ENV VITE_APP_WS_SERVER_URL=${PUBLIC_URL} \
    VITE_APP_BACKEND_V2_GET_URL=${PUBLIC_URL}/api/v2/ \
    VITE_APP_BACKEND_V2_POST_URL=${PUBLIC_URL}/api/v2/post/ \
    VITE_APP_STORAGE_API_URL=/api \
    VITE_APP_FIREBASE_CONFIG={} \
    VITE_APP_ENABLE_TRACKING=false

RUN test -n "$PUBLIC_URL" && pnpm build:app:docker

FROM nginx:stable-alpine

COPY --from=build /opt/node_app/excalidraw-app/build /usr/share/nginx/html
COPY --from=selfhost nginx.conf /etc/nginx/conf.d/default.conf

HEALTHCHECK CMD wget -q -O /dev/null http://127.0.0.1 || exit 1
