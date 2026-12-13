"""snag — a small, self-hosted media downloader.

Paste a link, pick a mode, get the file. Powered by yt-dlp + ffmpeg.
"""
from __future__ import annotations

import base64
import ipaddress
import os
import re
import secrets
import shutil
import socket
import tempfile
import threading
import time
import uuid
import zipfile
from collections import defaultdict, deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse

import yt_dlp
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, model_validator

# ---------------------------------------------------------------- config ----
MAX_DURATION = int(os.getenv("SNAG_MAX_DURATION", 3 * 60 * 60))      # seconds
MAX_FILESIZE = int(os.getenv("SNAG_MAX_FILESIZE", 2 * 1024 ** 3))     # bytes
MAX_JOBS = int(os.getenv("SNAG_MAX_JOBS", 4))                         # concurrent
JOB_TTL = int(os.getenv("SNAG_JOB_TTL", 15 * 60))                     # seconds
RATE_LIMIT = int(os.getenv("SNAG_RATE_LIMIT", 20))                    # req / min / IP
MAX_BATCH = int(os.getenv("SNAG_MAX_BATCH", 50))                      # links per batch / playlist
ALLOW_PRIVATE = os.getenv("SNAG_ALLOW_PRIVATE", "0") == "1"
# Netscape-format cookies.txt (export from a logged-in browser) — helps with
# YouTube's "confirm you're not a bot", Instagram, X, age-restricted content.
COOKIES = os.getenv("SNAG_COOKIES", "")
# or read cookies straight from a local browser, e.g. "firefox", "chrome", "chrome:Profile 1"
COOKIES_FROM_BROWSER = os.getenv("SNAG_COOKIES_FROM_BROWSER", "")
if COOKIES and not Path(COOKIES).is_file():
    raise SystemExit(f"SNAG_COOKIES points to a missing file: {COOKIES}")
WORK_DIR = Path(os.getenv("SNAG_WORK_DIR", tempfile.gettempdir())) / "snag"
WORK_DIR.mkdir(parents=True, exist_ok=True)

# Shared password for the whole site (browser shows a login box; any username works).
PASSWORD = os.getenv("SNAG_PASSWORD", "")
# Behind Cloudflare Tunnel / a reverse proxy, read the visitor's IP from its headers
# (only enable when snag isn't reachable directly, or the header can be faked).
TRUST_PROXY = os.getenv("SNAG_TRUST_PROXY", "0") == "1"

STATIC = Path(__file__).parent / "static"

# ---------------------------------------------------------------- models ----
Mode = Literal["auto", "audio", "mute"]
Quality = Literal["max", "2160", "1440", "1080", "720", "480", "360", "240", "144"]
AudioFormat = Literal["best", "mp3", "ogg", "wav", "opus", "m4a"]
Codec = Literal["h264", "av1", "vp9"]


class InfoReq(BaseModel):
    url: str = Field(max_length=2048)
    playlist: bool = False      # for links that are both a video and a playlist (…watch?v=x&list=y)


class DownloadReq(BaseModel):
    url: str | None = Field(None, max_length=2048)          # single link
    urls: list[str] = Field(default_factory=list)           # batch / playlist selection
    zip_name: str = Field("snag", max_length=100)
    mode: Mode = "auto"
    quality: Quality = "1080"
    audio_format: AudioFormat = "mp3"
    audio_bitrate: Literal["320", "256", "192", "128", "96", "64"] = "128"
    codec: Codec = "h264"

    @model_validator(mode="after")
    def _links(self):
        links = [u.strip() for u in ([self.url] if self.url else []) + self.urls if u and u.strip()]
        links = list(dict.fromkeys(links))                  # dedupe, keep order
        if not links:
            raise ValueError("no links given")
        if len(links) > MAX_BATCH:
            raise ValueError(f"too many links — the limit is {MAX_BATCH} per batch")
        if any(len(u) > 2048 for u in links):
            raise ValueError("a link is too long")
        self.urls, self.url = links, None
        return self


@dataclass
class Item:
    url: str
    status: str = "queued"          # queued | downloading | processing | done | error
    progress: float = 0.0
    title: str = ""
    error: str = ""
    file: Path | None = None


@dataclass
class Job:
    id: str
    dir: Path
    items: list[Item]
    status: str = "queued"          # queued | downloading | processing | zipping | done | error
    current: int = 0
    speed: str = ""
    eta: str = ""
    error: str = ""
    file: Path | None = None        # single file, or zip of all files for a batch
    filename: str = ""
    created: float = field(default_factory=time.time)

    @property
    def progress(self) -> float:
        if self.status == "done":
            return 100.0
        n = len(self.items)
        finished = sum(1 for i in self.items if i.status in ("done", "error"))
        cur = self.items[self.current] if self.current < n else None
        part = cur.progress / 100 if cur and cur.status not in ("done", "error") else 0
        return min(99.0, (finished + part) / n * 100)


JOBS: dict[str, Job] = {}
JOBS_LOCK = threading.Lock()
SLOTS = threading.BoundedSemaphore(MAX_JOBS)
HITS: dict[str, deque] = defaultdict(deque)

app = FastAPI(title="snag", docs_url=None, redoc_url=None)


@app.middleware("http")
async def password_gate(request: Request, call_next):
    if PASSWORD and request.url.path != "/api/health":
        ok = False
        auth = request.headers.get("authorization", "")
        if auth.lower().startswith("basic "):
            try:
                _, _, pw = base64.b64decode(auth[6:]).decode().partition(":")
                ok = secrets.compare_digest(pw.encode(), PASSWORD.encode())
            except Exception:  # noqa: BLE001
                ok = False
        if not ok:
            return JSONResponse({"error": "password required"}, status_code=401,
                                headers={"WWW-Authenticate": 'Basic realm="snag", charset="UTF-8"'})
    return await call_next(request)


# --------------------------------------------------------------- helpers ----
def client_ip(request: Request) -> str:
    if TRUST_PROXY:
        cf = request.headers.get("cf-connecting-ip")
        if cf:
            return cf.strip()
        xff = request.headers.get("x-forwarded-for")
        if xff:
            return xff.split(",")[0].strip()
    return request.client.host if request.client else "?"


def rate_limit(request: Request) -> None:
    ip = client_ip(request)
    now = time.time()
    q = HITS[ip]
    while q and now - q[0] > 60:
        q.popleft()
    if len(q) >= RATE_LIMIT:
        raise HTTPException(429, "slow down — too many requests, try again in a minute")
    q.append(now)


def check_url(url: str) -> str:
    url = url.strip()
    if not re.match(r"^https?://", url, re.I):
        url = "https://" + url
    p = urlparse(url)
    if p.scheme not in ("http", "https") or not p.hostname:
        raise HTTPException(400, "that doesn't look like a valid link")
    if not ALLOW_PRIVATE:
        # block SSRF into the host's private network
        try:
            infos = socket.getaddrinfo(p.hostname, None)
        except socket.gaierror:
            raise HTTPException(400, "couldn't resolve that host")
        for info in infos:
            ip = ipaddress.ip_address(info[4][0])
            if not ip.is_global:
                raise HTTPException(400, "links to private/internal addresses aren't allowed")
    return url


def clean_error(e: Exception) -> str:
    msg = re.sub(r"\x1b\[[0-9;]*m", "", str(e))
    msg = msg.replace("ERROR: ", "").replace("\r", "").strip()
    if "Unable to connect to proxy" in msg or "Tunnel connection failed" in msg \
            or "Connection refused" in msg or "timed out" in msg:
        return "couldn't reach the site's media server — the network may be blocking it"
    msg = re.sub(r"^\[[^\]]+\]\s*[^:]*:\s*", "", msg)
    if "Unsupported URL" in msg:
        return "this service isn't supported (or the link isn't a media page)"
    if "not a bot" in msg or "confirm your age" in msg.lower():
        return ("the site wants a signed-in session — the server admin can set "
                "SNAG_COOKIES (see README)" if not (COOKIES or COOKIES_FROM_BROWSER)
                else "the site rejected the saved cookies — they may have expired")
    if "Private video" in msg or "login" in msg.lower() or "sign in" in msg.lower():
        return "this content is private or needs a login"
    if "Unable to download webpage" in msg or "HTTP Error 404" in msg:
        return "couldn't reach that page — check the link"
    return msg[:300]


def cookie_opts(workdir: Path | None = None) -> dict:
    if COOKIES:
        # yt-dlp writes refreshed cookies back to the file it was given, so hand
        # each run its own copy to keep concurrent jobs from clobbering the original.
        dst = (workdir or Path(tempfile.mkdtemp(dir=WORK_DIR))) / ".cookies.txt"
        shutil.copyfile(COOKIES, dst)
        return {"cookiefile": str(dst)}
    if COOKIES_FROM_BROWSER:
        name, _, profile = COOKIES_FROM_BROWSER.partition(":")
        return {"cookiesfrombrowser": (name, profile or None, None, None)}
    return {}


def base_opts() -> dict:
    return {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "noprogress": True,
        "socket_timeout": 20,
        "retries": 3,
        "max_filesize": MAX_FILESIZE,
        "restrictfilenames": False,
        "windowsfilenames": True,
    }


def format_selector(req: DownloadReq) -> str:
    if req.mode == "audio":
        return "bestaudio/best"
    h = "" if req.quality == "max" else f"[height<={req.quality}]"
    vc = {"h264": "[vcodec^=avc1]", "av1": "[vcodec^=av01]", "vp9": "[vcodec^=vp09]"}[req.codec]
    ac = "[acodec^=mp4a]" if req.codec == "h264" else ""
    if req.mode == "mute":
        return f"bv*{h}{vc}/bv*{h}/b{h}/bv*/b"
    return (f"bv*{h}{vc}+ba{ac}/bv*{h}{vc}+ba/bv*{h}+ba/b{h}/bv*+ba/b")


def build_opts(req: DownloadReq, job: Job, item: Item, out: Path) -> dict:
    opts = {**base_opts(), **cookie_opts(out)}
    opts["outtmpl"] = str(out / "%(title).150B.%(ext)s")
    opts["format"] = format_selector(req)
    opts["match_filter"] = yt_dlp.utils.match_filter_func(f"!is_live & duration <=? {MAX_DURATION}")
    pp: list[dict] = []
    if req.mode == "audio":
        if req.audio_format != "best":
            codec = "vorbis" if req.audio_format == "ogg" else req.audio_format
            pp.append({"key": "FFmpegExtractAudio", "preferredcodec": codec,
                       "preferredquality": req.audio_bitrate})
        else:
            pp.append({"key": "FFmpegExtractAudio", "preferredcodec": "best"})
        pp.append({"key": "FFmpegMetadata", "add_metadata": True})
    else:
        opts["merge_output_format"] = "mp4" if req.codec == "h264" else "webm/mkv/mp4"
        if req.mode == "mute":
            pp.append({"key": "FFmpegCopyStream"})
            opts["postprocessor_args"] = {"copystream": ["-an"]}
    opts["postprocessors"] = pp

    def hook(d: dict) -> None:
        if d["status"] == "downloading":
            job.status = item.status = "downloading"
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            if total:
                item.progress = min(99.0, d.get("downloaded_bytes", 0) / total * 100)
            job.speed = (d.get("_speed_str") or "").strip()
            job.eta = (d.get("_eta_str") or "").strip()
        elif d["status"] == "finished":
            job.status = item.status = "processing"

    def pp_hook(d: dict) -> None:
        if d["status"] == "started":
            job.status = item.status = "processing"

    opts["progress_hooks"] = [hook]
    opts["postprocessor_hooks"] = [pp_hook]
    return opts


def media_files(d: Path) -> list[Path]:
    return [f for f in d.iterdir() if f.is_file() and not f.name.startswith(".")
            and not f.name.endswith((".part", ".ytdl"))]


def download_item(req: DownloadReq, job: Job, item: Item, out: Path) -> None:
    try:
        item.status = "downloading"
        with yt_dlp.YoutubeDL(build_opts(req, job, item, out)) as ydl:
            info = ydl.extract_info(item.url, download=True)
            if info is None:
                raise RuntimeError("skipped (too long, live, or filtered)")
            item.title = info.get("title") or item.url
        files = media_files(out)
        if not files:
            raise RuntimeError("no file was produced (it may be over the size limit)")
        item.file = max(files, key=lambda x: x.stat().st_size)
        item.progress, item.status = 100.0, "done"
    except Exception as e:  # noqa: BLE001
        item.status, item.error = "error", clean_error(e)


def unique_name(name: str, used: set[str]) -> str:
    stem, dot, ext = name.rpartition(".")
    if not dot:
        stem, ext = name, ""
    cand, n = name, 2
    while cand.lower() in used:
        cand = f"{stem} ({n}).{ext}" if ext else f"{stem} ({n})"
        n += 1
    used.add(cand.lower())
    return cand


def run_job(job: Job, req: DownloadReq) -> None:
    with SLOTS:
        try:
            for idx, item in enumerate(job.items):
                job.current, job.speed, job.eta = idx, "", ""
                out = job.dir / f"{idx:03d}"
                out.mkdir()
                download_item(req, job, item, out)
            ok = [i for i in job.items if i.status == "done"]
            if not ok:
                raise RuntimeError(job.items[0].error if len(job.items) == 1
                                   else "none of the links could be downloaded")
            if len(job.items) == 1:
                job.file = ok[0].file
            else:
                job.status = "zipping"
                safe = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", req.zip_name).strip() or "snag"
                job.file = job.dir / f"{safe}.zip"
                used: set[str] = set()
                # media is already compressed — store, don't deflate
                with zipfile.ZipFile(job.file, "w", zipfile.ZIP_STORED, allowZip64=True) as z:
                    for i in ok:
                        z.write(i.file, unique_name(i.file.name, used))
            job.filename = job.file.name
            job.status = "done"
        except Exception as e:  # noqa: BLE001
            job.status, job.error = "error", clean_error(e)


def janitor() -> None:
    while True:
        time.sleep(60)
        now = time.time()
        with JOBS_LOCK:
            for jid in [j for j, job in JOBS.items() if now - job.created > JOB_TTL]:
                shutil.rmtree(JOBS.pop(jid).dir, ignore_errors=True)
            live = {job.dir for job in JOBS.values()}
        # leftovers from crashes/restarts
        for d in WORK_DIR.iterdir():
            if d.is_dir() and d not in live and now - d.stat().st_mtime > JOB_TTL:
                shutil.rmtree(d, ignore_errors=True)
        for q in list(HITS.values()):
            while q and now - q[0] > 60:
                q.popleft()


threading.Thread(target=janitor, daemon=True).start()


# ------------------------------------------------------------------- api ----
def thumb_of(e: dict) -> str | None:
    if e.get("thumbnail"):
        return e["thumbnail"]
    th = [t for t in e.get("thumbnails") or [] if t.get("url")]
    return th[-1]["url"] if th else None


@app.post("/api/info")
def info(req: InfoReq, request: Request):
    rate_limit(request)
    url = check_url(req.url)
    tmp = Path(tempfile.mkdtemp(dir=WORK_DIR))
    opts = {**base_opts(), **cookie_opts(tmp), "skip_download": True,
            "noplaylist": not req.playlist,
            "extract_flat": "in_playlist",        # list playlist entries without resolving each one
            "playlistend": MAX_BATCH + 1}
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            i = ydl.extract_info(url, download=False)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(422, clean_error(e))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    if i.get("_type") == "playlist":
        entries = []
        for e in i.get("entries") or []:
            if not e:
                continue
            link = e.get("url") or e.get("webpage_url")
            if not link or not re.match(r"^https?://", link):
                link = e.get("webpage_url") or e.get("original_url")
            if not link:
                continue
            entries.append({"url": link, "title": e.get("title") or link,
                            "duration": e.get("duration"), "thumbnail": thumb_of(e),
                            "uploader": e.get("uploader") or e.get("channel")})
        if not entries:
            raise HTTPException(422, "this playlist is empty or private")
        if len(entries) == 1:                       # e.g. single-post "playlists" — treat as one item
            req2 = entries[0]
            return {"type": "single", "title": req2["title"], "uploader": req2["uploader"],
                    "thumbnail": req2["thumbnail"], "duration": req2["duration"],
                    "service": i.get("extractor_key"), "heights": [], "has_video": True,
                    "is_live": False, "url": req2["url"]}
        return {
            "type": "playlist",
            "title": i.get("title") or "playlist",
            "uploader": i.get("uploader") or i.get("channel"),
            "service": i.get("extractor_key"),
            "entries": entries[:MAX_BATCH],
            "truncated": len(entries) > MAX_BATCH,
            "limit": MAX_BATCH,
        }

    heights = sorted({f.get("height") for f in i.get("formats") or [] if f.get("height")}, reverse=True)
    fmts = i.get("formats") or [i]
    return {
        "type": "single",
        "title": i.get("title"),
        "uploader": i.get("uploader") or i.get("channel"),
        "thumbnail": thumb_of(i),
        "duration": i.get("duration"),
        "service": i.get("extractor_key"),
        "heights": heights,
        "has_video": any(f.get("vcodec") != "none" for f in fmts),
        "is_live": bool(i.get("is_live")),
        "url": url,
        "in_playlist": bool(re.search(r"[?&]list=", url)),
    }


@app.post("/api/download")
def download(req: DownloadReq, request: Request):
    rate_limit(request)
    req.urls = [check_url(u) for u in req.urls]
    jid = uuid.uuid4().hex
    d = WORK_DIR / jid
    d.mkdir()
    job = Job(id=jid, dir=d, items=[Item(url=u) for u in req.urls])
    with JOBS_LOCK:
        JOBS[jid] = job
    threading.Thread(target=run_job, args=(job, req), daemon=True).start()
    return {"id": jid, "count": len(job.items)}


def get_job(jid: str) -> Job:
    job = JOBS.get(jid)
    if not job:
        raise HTTPException(404, "job not found (it may have expired)")
    return job


@app.get("/api/jobs/{jid}")
def job_status(jid: str):
    job = get_job(jid)
    return {
        "status": job.status, "progress": round(job.progress, 1), "speed": job.speed,
        "eta": job.eta, "error": job.error, "filename": job.filename, "current": job.current,
        "items": [{"url": i.url, "title": i.title, "status": i.status, "progress": round(i.progress, 1),
                   "error": i.error, "filename": i.file.name if i.file else ""} for i in job.items],
    }


@app.get("/api/jobs/{jid}/file")
def job_file(jid: str):
    """The single file, or a zip of everything for a batch."""
    job = get_job(jid)
    if job.status != "done" or not job.file or not job.file.exists():
        raise HTTPException(404, "file not ready or expired")
    return FileResponse(job.file, filename=job.filename, media_type="application/octet-stream")


@app.get("/api/jobs/{jid}/file/{idx}")
def job_item_file(jid: str, idx: int):
    """One file out of a batch, available as soon as that item finishes."""
    job = get_job(jid)
    if not 0 <= idx < len(job.items):
        raise HTTPException(404, "no such item")
    item = job.items[idx]
    if item.status != "done" or not item.file or not item.file.exists():
        raise HTTPException(404, "file not ready or expired")
    return FileResponse(item.file, filename=item.file.name, media_type="application/octet-stream")


@app.get("/api/health")
def health():
    return {"ok": True, "yt_dlp": yt_dlp.version.__version__, "ffmpeg": bool(shutil.which("ffmpeg")),
            "cookies": bool(COOKIES or COOKIES_FROM_BROWSER)}


@app.exception_handler(RequestValidationError)
async def validation_err(_: Request, exc: RequestValidationError):
    first = exc.errors()[0] if exc.errors() else {}
    msg = str(first.get("msg", "invalid request")).removeprefix("Value error, ")
    return JSONResponse({"error": msg}, status_code=422)


@app.exception_handler(HTTPException)
async def http_err(_: Request, exc: HTTPException):
    return JSONResponse({"error": exc.detail}, status_code=exc.status_code)


app.mount("/", StaticFiles(directory=STATIC, html=True), name="static")

if __name__ == "__main__":
    import uvicorn
    if not PASSWORD:
        print("snag: WARNING — SNAG_PASSWORD is not set, anyone with the link can use this server")
    uvicorn.run(app, host=os.getenv("HOST", "0.0.0.0"), port=int(os.getenv("PORT", 8080)))
