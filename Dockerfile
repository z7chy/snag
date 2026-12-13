FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py entrypoint.sh ./
COPY static ./static
RUN useradd -m snag && chmod +x entrypoint.sh && chown -R snag /app
USER snag
ENV PYTHONUNBUFFERED=1
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD python -c "import os, urllib.request as u; u.urlopen('http://localhost:%s/api/health' % os.getenv('PORT', '8080'))" || exit 1
ENTRYPOINT ["./entrypoint.sh"]
