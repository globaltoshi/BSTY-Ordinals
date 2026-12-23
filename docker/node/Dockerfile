# GlobalBoost Core 25.x node (globalboostd) for BSTY Ordinals.
# Uses the official Linux release, or the identical binary shipped in GlobalBoost Wallet
# 0.6.0 when the official download is unavailable. The binary's SHA-256 is checked.
FROM debian:bookworm-slim
ARG REL=https://github.com/GlobalBoost/GlobalBoost-Y/releases/download/v25.x
ARG TGZ=globalboost-25.0.0-x86_64-pc-linux-gnu.tar.gz
ARG TGZ_SHA=60ba638934e15137f2aaffdf21da68ba546fb27864bf81ca14fe7b3f75d2e26c
ARG MIRROR=https://github.com/GlobalBoo-st/GlobalBoost-Wallet/releases/download/v0.6.0/GlobalBoost_0.6.0_amd64.deb
ARG MIRROR_SHA=e0daa848fa119624bb6586fb76a2cf21175c5941fa4b8510e77ed9c19b6e50c1
ARG BIN_SHA=d75efe8f5831ea2377bf79ce17f4406b665bd19f0516cf1c95d8d557594d0f2d
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl unzip jq tini \
  && rm -rf /var/lib/apt/lists/*
RUN set -eu; cd /tmp; \
  if curl -fsSL --retry 3 -o core.tgz "$REL/$TGZ" && echo "$TGZ_SHA  core.tgz" | sha256sum -c -; then \
    tar -xzf core.tgz && install -m 0755 x86_64-pc-linux-gnu/globalboostd /usr/local/bin/globalboostd \
      && install -m 0755 x86_64-pc-linux-gnu/globalboost-cli /usr/local/bin/globalboost-cli 2>/dev/null || true; \
  else \
    curl -fsSL --retry 3 -o gb.deb "$MIRROR" && echo "$MIRROR_SHA  gb.deb" | sha256sum -c - \
      && dpkg-deb -x gb.deb deb && install -m 0755 deb/usr/bin/globalboostd /usr/local/bin/globalboostd; \
  fi; \
  echo "$BIN_SHA  /usr/local/bin/globalboostd" | sha256sum -c -; \
  rm -rf /tmp/*
COPY docker/node/entrypoint.sh /usr/local/bin/globalboostd-entrypoint
RUN useradd --system --home /data --shell /usr/sbin/nologin bsty && mkdir -p /data && chown bsty:bsty /data
USER bsty
VOLUME /data
EXPOSE 8225 8226
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/globalboostd-entrypoint"]
