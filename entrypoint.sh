#!/bin/sh
# Sites change often and yt-dlp ships fixes almost daily: grab the newest one on every start.
if [ "${SNAG_UPDATE_YTDLP:-1}" = "1" ]; then
  echo "snag: updating yt-dlp…"
  pip install --user --no-cache-dir --disable-pip-version-check -q -U yt-dlp \
    || echo "snag: yt-dlp update failed, using the bundled version"
fi
exec python app.py
