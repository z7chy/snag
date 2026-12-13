# snag

A small, self-hosted media downloader. Paste a link, get the file — no ads, no trackers.
Backed by [yt-dlp](https://github.com/yt-dlp/yt-dlp) (1000+ supported sites) and ffmpeg.

## Features
- **auto** (video + audio), **audio** only, or **mute** (video only) modes
- video quality cap (144p → 4k / max) and preferred codec (h264 / av1 / vp9)
- audio format (best, mp3, ogg, opus, m4a, wav) and bitrate
- live progress, recent-downloads history, light/dark theme, paste-anywhere
- settings and history stay in your browser (localStorage); nothing is tracked server-side
- files are deleted from the server automatically after 15 minutes

## Run

```bash
pip install -r requirements.txt   # also needs ffmpeg on PATH
python app.py                     # → http://localhost:8080
```

or with Docker:

```bash
docker build -t snag . && docker run -p 8080:8080 snag
```

## Configuration (env vars)

| var | default | meaning |
|---|---|---|
| `PORT` / `HOST` | `8080` / `0.0.0.0` | listen address |
| `SNAG_MAX_DURATION` | `10800` | longest media allowed, seconds |
| `SNAG_MAX_FILESIZE` | `2147483648` | per-file size cap, bytes |
| `SNAG_MAX_JOBS` | `4` | concurrent downloads |
| `SNAG_JOB_TTL` | `900` | seconds before finished files are deleted |
| `SNAG_RATE_LIMIT` | `20` | API requests per minute per IP |
| `SNAG_ALLOW_PRIVATE` | `0` | `1` allows links to private/internal IPs (SSRF guard off) |
| `SNAG_WORK_DIR` | system temp | where temporary files live |

## API

- `POST /api/info` `{url}` → title, thumbnail, duration, available heights
- `POST /api/download` `{url, mode, quality, codec, audio_format, audio_bitrate}` → `{id}`
- `GET /api/jobs/{id}` → status / progress
- `GET /api/jobs/{id}/file` → the file
- `GET /api/health`

Keep yt-dlp updated (`pip install -U yt-dlp`) — sites change often.
Only download content you have the right to.
