# BSTY Ordinals indexer image: builds `bsty-ord` and runs its explorer and API.
FROM rust:1-bookworm AS build
WORKDIR /src
COPY . .
RUN cargo build --release --bin bsty-ord

FROM debian:bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl tini \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/release/bsty-ord /usr/local/bin/bsty-ord
COPY docker/indexer/entrypoint.sh /usr/local/bin/bsty-ordinals-entrypoint
RUN useradd --system --home /data --shell /usr/sbin/nologin ord && mkdir -p /data && chown ord:ord /data
ENV ORD_DATA_DIR=/data \
    ORD_CHAIN=mainnet \
    ORD_INDEX_RUNES=true \
    ORD_INDEX_ADDRESSES=true \
    ORD_HTTP_PORT=8080
USER ord
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=10s --start-period=120s \
  CMD curl -fsS http://127.0.0.1:${ORD_HTTP_PORT}/blockheight || exit 1
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/bsty-ordinals-entrypoint"]
