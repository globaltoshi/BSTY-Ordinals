# BSTY Ordinals website: showcase, search, knowledge base, analytics and admin.
# Standard-library Python only, so the image needs nothing beyond python:slim.
FROM python:3.12-slim
WORKDIR /app
COPY site/ /app/
RUN rm -rf /app/data && mkdir -p /data && chown -R nobody:nogroup /data
ENV SITE_PORT=8000 \
    DATA_DIR=/data \
    ORD_URL=http://indexer:8080 \
    PYTHONUNBUFFERED=1
# Which commit this image was built from; shown by /healthz.
ARG SITE_BUILD=
ENV SITE_BUILD=$SITE_BUILD
USER nobody
VOLUME /data
EXPOSE 8000
HEALTHCHECK --interval=60s --timeout=10s --start-period=30s \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=5)" || exit 1
CMD ["python3", "server.py"]
