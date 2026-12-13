# snag

![snag](screenshot.png)

A small, self-hosted media downloader. Paste a link, get the file — no ads, no trackers.
Backed by [yt-dlp](https://github.com/yt-dlp/yt-dlp) (1000+ supported sites) and ffmpeg.

## Features
- **batch downloads**: paste several links (one per line) and get them all, zipped
- **playlists**: paste a playlist/channel/album link, tick the items you want, download as a zip
  (YouTube links that are both a video and a playlist offer "load the whole playlist")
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
| `SNAG_MAX_BATCH` | `50` | max links per batch / items shown from a playlist |
| `SNAG_RATE_LIMIT` | `20` | API requests per minute per IP |
| `SNAG_ALLOW_PRIVATE` | `0` | `1` allows links to private/internal IPs (SSRF guard off) |
| `SNAG_COOKIES` | — | path to a cookies.txt (see below) |
| `SNAG_COOKIES_FROM_BROWSER` | — | read cookies from a local browser: `firefox`, `chrome`, `chrome:Profile 1`… |
| `SNAG_WORK_DIR` | system temp | where temporary files live |

## Cookies (YouTube on servers, Instagram, X, age-restricted)

Sites often block downloads from datacenter IPs ("sign in to confirm you're not a bot")
or require login. Give snag a signed-in session:

1. In a private/incognito window, log in to the site (use a throwaway account).
2. Export cookies in Netscape format with an extension such as "Get cookies.txt LOCALLY",
   then close that window without logging out (so the session isn't rotated).
3. Point snag at the file — one file can hold cookies for several sites:

```bash
SNAG_COOKIES=/path/to/cookies.txt python app.py
docker run -p 8080:8080 -v /path/to/cookies.txt:/cookies.txt:ro -e SNAG_COOKIES=/cookies.txt snag
```

Running on your own desktop? `SNAG_COOKIES_FROM_BROWSER=firefox` skips the export step.
snag gives each download its own copy of the file, so the original is never modified.
Cookies grant access to that account — keep the file private and don't use your main account.
`/api/health` shows `"cookies": true` when they're loaded.

## API

- `POST /api/info` `{url, playlist?}` → `{type: "single", title, thumbnail, duration, heights…}`
  or `{type: "playlist", title, entries: [{url, title, duration, thumbnail}], truncated}`
- `POST /api/download` `{url | urls[], mode, quality, codec, audio_format, audio_bitrate, zip_name?}` → `{id, count}`
- `GET /api/jobs/{id}` → overall status / progress, plus per-item `items[]`
- `GET /api/jobs/{id}/file` → the file (a `.zip` when there's more than one link)
- `GET /api/jobs/{id}/file/{n}` → one item of a batch, available as soon as it finishes
- `GET /api/health`

Keep yt-dlp updated (`pip install -U yt-dlp`) — sites change often.
Only download content you have the right to.
