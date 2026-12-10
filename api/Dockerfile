FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --chown=node:node src/ ./src/
COPY --chown=node:node migrations/ ./migrations/
ENV NODE_ENV=production
USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
