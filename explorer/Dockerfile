# BSTY Scan, the block explorer. Standard-library Python only.
FROM python:3.12-slim
WORKDIR /app
COPY explorer/ /app/
RUN rm -rf /app/data /app/tests && mkdir -p /data && chown -R nobody:nogroup /data
ENV EXPLORER_PORT=8001 \
    DATA_DIR=/data \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
USER nobody
VOLUME /data
EXPOSE 8001
HEALTHCHECK --interval=60s --timeout=10s --start-period=30s \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8001/healthz', timeout=5)" || exit 1
CMD ["python3", "server.py"]
