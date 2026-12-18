FROM node:24-alpine
WORKDIR /app
COPY server.mjs .
ENV PORT=8787 DATA_DIR=/data NODE_ENV=production
VOLUME /data
USER node
EXPOSE 8787
HEALTHCHECK CMD wget -q -O /dev/null http://127.0.0.1:8787/api/health || exit 1
CMD ["node", "server.mjs"]
