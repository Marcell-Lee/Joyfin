FROM node:24-alpine

WORKDIR /app

ENV NODE_ENV=production \
    HOSTED_HOST=127.0.0.1 \
    HOSTED_PORT=12440 \
    HOSTED_DATA_DIR=/data \
    PUBLIC_DIR=/public

RUN mkdir -p /data /public && chown -R node:node /data /public

COPY --chown=node:node package.json ./
COPY --chown=node:node model-provider.mjs ./
COPY --chown=node:node hosted ./hosted

USER node

EXPOSE 12440

CMD ["node", "hosted/server.mjs"]
