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

## Easiest: one-click cloud deploy (no computer needed)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/z7chy/snag)

1. Click the button and sign in to Render with GitHub.
2. Type a password when it asks for `SNAG_PASSWORD`, then click **Deploy**.
3. After a few minutes you get a permanent link like `https://snag-xxxx.onrender.com`. Share it and the password.

Free plan notes: it sleeps after 15 minutes without visitors, so the first visit after that takes about a minute;
it has 512 MB of RAM (fine for normal use, slow for 4k). To update snag or yt-dlp: **Manual Deploy → Deploy latest commit**.

**YouTube on cloud servers:** YouTube often blocks them ("confirm you're not a bot"). Fix it once:
export a `cookies.txt` (see [Cookies](#cookies-youtube-on-servers-instagram-x-age-restricted)), then in Render open your service →
**Environment → Secret Files** → add a file named `cookies.txt` with its contents, and add the
environment variable `SNAG_COOKIES=/etc/secrets/cookies.txt`. Save, and it redeploys.

## Your own server (always on, best for YouTube)

One command on a fresh Ubuntu / Debian / Raspberry Pi OS machine. It installs Docker, asks for a
password, starts snag with a shareable link, and updates itself nightly:

```bash
curl -fsSL https://raw.githubusercontent.com/z7chy/snag/main/install.sh | sudo bash
```

Full checklist, from blank hardware to shared link: **[SERVER.md](SERVER.md)**

## Run it at home and share it (best for YouTube)

Run it on a computer at home and share it through a free Cloudflare Tunnel: you get a public
`https://` link, no router setup, and a home internet connection is much less likely to hit
YouTube's "confirm you're not a bot" wall than a cloud server.

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Windows / Mac) or Docker (Linux).
2. Get snag and set a password:

   ```bash
   git clone https://github.com/z7chy/snag && cd snag
   cp .env.example .env        # then edit SNAG_PASSWORD in .env
   ```

3. Start it:

   ```bash
   docker compose up -d
   ```

4. Get your link:

   ```bash
   docker compose logs tunnel | grep trycloudflare
   ```

Send your friends the `https://….trycloudflare.com` link and the password (any username works in
the login box). snag keeps running in the background and restarts with Docker, and it updates
yt-dlp every time it starts. The computer has to stay on while people use it.

| task | command |
|---|---|
| stop | `docker compose down` |
| update snag | `git pull && docker compose up -d --build` |
| update yt-dlp only | `docker compose restart snag` |
| see what's happening | `docker compose logs -f snag` |

### Permanent link

The quick-tunnel link changes every time it restarts. To get a fixed address like
`snag.yourdomain.com` (needs a free Cloudflare account and a domain on Cloudflare):

1. Cloudflare dashboard → **Zero Trust → Networks → Tunnels → Create a tunnel** (cloudflared).
2. Copy the token it shows. Under **Public hostname**, add your hostname with service `http://snag:8080`.
3. In `.env`: `TUNNEL_ARGS=tunnel --no-autoupdate run --token <your token>`, then `docker compose up -d`.

### Without Docker

```bash
pip install -r requirements.txt            # plus ffmpeg on PATH
SNAG_PASSWORD=secret SNAG_TRUST_PROXY=1 python app.py
cloudflared tunnel --url http://localhost:8080   # in a second terminal
```

### On a server instead

`docker compose up -d` works the same on any VPS or always-on box (a Raspberry Pi 4/5 is fine).
On cloud servers YouTube often asks for sign-in: add cookies (below).

## Configuration (env vars)

| var | default | meaning |
|---|---|---|
| `PORT` / `HOST` | `8080` / `0.0.0.0` | listen address |
| `SNAG_MAX_DURATION` | `10800` | longest media allowed, seconds |
| `SNAG_MAX_FILESIZE` | `2147483648` | per-file size cap, bytes |
| `SNAG_MAX_JOBS` | `4` | concurrent downloads |
| `SNAG_JOB_TTL` | `900` | seconds before finished files are deleted |
| `SNAG_MAX_BATCH` | `50` | max links per batch / items shown from a playlist |
| `SNAG_PASSWORD` | — | require this password for the whole site (any username) |
| `SNAG_TRUST_PROXY` | `0` | `1` = take the visitor IP from Cloudflare/proxy headers (set by docker-compose) |
| `SNAG_UPDATE_YTDLP` | `1` | Docker only: update yt-dlp on every container start |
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
```

With docker-compose, put `cookies.txt` in the snag folder and uncomment the two
`SNAG_COOKIES_*` lines in `.env`.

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
