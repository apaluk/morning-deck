# The Morning Deck board (scripts/board-server.mjs). Build context: the repository folder (docker-compose.yml).
# It needs only the packages for production, the server, the page, the card files of board/cards and the widget
# definitions of panels/<name>/panel.json (the kinds of widgets).
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY scripts/ scripts/
COPY panels/ panels/
COPY board/ board/
# The layout of the user is in /data (the volume board_data). The user `node` must own it.
RUN mkdir -p /data && chown node:node /data
ENV BOARD_HOST=0.0.0.0 BOARD_PORT=3000 BOARD_DATA=/data
USER node
EXPOSE 3000
CMD ["node", "scripts/board-server.mjs"]
