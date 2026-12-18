FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-fund --no-audit && npm cache clean --force
COPY server.mjs scene.mjs ./
ENV PORT=8790 NODE_ENV=production
USER node
EXPOSE 8790
HEALTHCHECK CMD wget -q -O /dev/null http://127.0.0.1:8790/health || exit 1
CMD ["node", "server.mjs"]
