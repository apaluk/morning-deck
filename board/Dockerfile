# The Morning Deck board (scripts/board-server.mjs). Build context: the repository folder (docker-compose.yml).
# The service `sync` uses the same image with another command. It needs only the packages for production, the server, the page, the shared card files of board/cards and the
# integrations of integrations/<name>/ (the kinds of widgets, their queries, templates and notifications).
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY scripts/ scripts/
COPY integrations/ integrations/
COPY board/ board/
# The card of the morning message (the sync service)
COPY workflow/message.js workflow/
# The layout of the user is in /data (the volume board_data). The user `node` must own it.
RUN mkdir -p /data && chown node:node /data
ENV BOARD_HOST=0.0.0.0 BOARD_PORT=3000 BOARD_DATA=/data
USER node
EXPOSE 3000
CMD ["node", "scripts/board-server.mjs"]
