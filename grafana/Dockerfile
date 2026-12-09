# Grafana with the Morning Deck colours: theme/patch.mjs changes the palette in Grafana's bundle (see that file).
ARG GRAFANA_VERSION=12.3.0
FROM grafana/grafana:${GRAFANA_VERSION} AS grafana

FROM node:20-alpine AS theme
COPY --from=grafana /usr/share/grafana/public/build /build
COPY theme/patch.mjs /patch.mjs
RUN node /patch.mjs /build /out

FROM grafana
COPY --from=theme /out/ /usr/share/grafana/public/build/
