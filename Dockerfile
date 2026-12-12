
# syntax=docker/dockerfile:1
FROM node:22-alpine
ENV NODE_ENV=production \
    AGENT_HOST=0.0.0.0 \
    AGENT_PORT=8080 \
    AGENT_SECRETS_DIR=/run/secrets \
    AGENT_STORE=sqlite \
    AGENT_STORE_PATH=/data/memory.db \
    AGENT_AUDIT_LOG=/data/audit.jsonl
WORKDIR /app
# No dependencies to install: the agent runs TypeScript directly on Node.
COPY package.json ./
COPY src ./src
# The service runs plain `node`, so the package managers bundled in the base image are not needed.
# Removing them shrinks the image and clears the vulnerability findings that live only inside npm.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && mkdir /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--experimental-strip-types", "--disable-warning=ExperimentalWarning", "src/server.ts"]
 