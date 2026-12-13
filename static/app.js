const $ = (s) => document.querySelector(s);
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem("snag:" + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem("snag:" + k, JSON.stringify(v)),
};

// ---------- settings ----------
const settings = Object.assign(
  { mode: "auto", quality: "1080", codec: "h264", audio_format: "mp3", audio_bitrate: "128" },
  store.get("settings", {})
);
const save = () => store.set("settings", settings);

document.querySelectorAll(".seg[data-key]").forEach((seg) => {
  const key = seg.dataset.key;
  const paint = () => seg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === settings[key]));
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    settings[key] = b.dataset.v; save(); paint();
  });
  paint();
});

const modeBtns = document.querySelectorAll("[data-mode]");
const paintMode = () => modeBtns.forEach((b) => b.classList.toggle("on", b.dataset.mode === settings.mode));
modeBtns.forEach((b) => b.addEventListener("click", () => { settings.mode = b.dataset.mode; save(); paintMode(); }));
paintMode();

$("#toggle-settings").addEventListener("click", (e) => {
  $("#settings").classList.toggle("hidden");
  e.currentTarget.classList.toggle("on");
});

// ---------- theme ----------
const applyTheme = (t) => { document.documentElement.dataset.theme = t; store.set("theme", t); };
applyTheme(store.get("theme", matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
$("#theme").addEventListener("click", () => applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"));

// ---------- input ----------
const url = $("#url"), go = $("#go");
const syncInput = () => { $("#clear").classList.toggle("hidden", !url.value); go.disabled = !url.value.trim(); };
url.addEventListener("input", syncInput);
$("#clear").addEventListener("click", () => { url.value = ""; syncInput(); url.focus(); });
$("#paste").addEventListener("click", async () => {
  try { url.value = (await navigator.clipboard.readText()).trim(); syncInput(); if (url.value) $("#form").requestSubmit(); }
  catch { toast("clipboard access was blocked — paste manually"); }
});
syncInput();

let toastT;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 3500);
}

// ---------- api ----------
async function api(path, body) {
  const r = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || (Array.isArray(j.detail) ? "invalid request" : j.detail) || `error ${r.status}`);
  return j;
}

const fmtDur = (s) => {
  if (!s) return ""; s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
};

function setStatus(text, cls = "", pct = null) {
  const s = $("#status"); s.className = "status " + cls; s.innerHTML = text;
  const f = $("#fill");
  if (pct === null) f.classList.add("indet"); else { f.classList.remove("indet"); f.style.width = pct + "%"; }
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let busy = false;
$("#form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const link = url.value.trim();
  if (!link || busy) return;
  busy = true; go.disabled = true; go.classList.add("busy");
  $("#result").classList.remove("hidden");
  $("#thumb").classList.add("none"); $("#title").textContent = link; $("#byline").textContent = "";
  setStatus("looking it up…");

  try {
    const info = await api("/api/info", { url: link });
    if (info.is_live) throw new Error("live streams can't be downloaded — wait until it ends");
    if (info.thumbnail) { $("#thumb").src = info.thumbnail; $("#thumb").classList.remove("none"); }
    $("#title").textContent = info.title || "untitled";
    $("#byline").textContent = [info.service?.toLowerCase(), info.uploader, fmtDur(info.duration)].filter(Boolean).join(" · ");

    const mode = info.has_video ? settings.mode : "audio";
    const { id } = await api("/api/download", { url: link, ...settings, mode });
    setStatus("starting…", "", 0);

    const job = await poll(id);
    const href = `/api/jobs/${id}/file`;
    setStatus(`ready — <a href="${href}" download>save ${esc(job.filename)}</a>`, "ok", 100);
    triggerDownload(href);
    addHistory({ title: info.title || link, url: link, mode, when: Date.now() });
  } catch (err) {
    setStatus(esc(err.message), "err", 0);
  } finally {
    busy = false; go.classList.remove("busy"); syncInput();
  }
});

async function poll(id) {
  for (;;) {
    await new Promise((r) => setTimeout(r, 700));
    const j = await api(`/api/jobs/${id}`);
    if (j.status === "error") throw new Error(j.error || "something went wrong");
    if (j.status === "done") return j;
    if (j.status === "processing") setStatus("processing (ffmpeg)…");
    else if (j.status === "queued") setStatus("waiting in queue…");
    else setStatus(`downloading ${j.progress.toFixed(0)}%${j.speed ? " · " + esc(j.speed) : ""}${j.eta ? " · " + esc(j.eta) + " left" : ""}`, "", j.progress);
  }
}

function triggerDownload(href) {
  const a = document.createElement("a"); a.href = href; a.download = ""; document.body.appendChild(a); a.click(); a.remove();
}

// ---------- history ----------
function renderHistory() {
  const h = store.get("history", []);
  $("#history-wrap").classList.toggle("hidden", !h.length);
  $("#history").innerHTML = h.map((x, i) =>
    `<li><small>${x.mode === "audio" ? "♪" : x.mode === "mute" ? "🔇" : "▶"}</small><span title="${esc(x.url)}">${esc(x.title)}</span>` +
    `<button data-i="${i}" title="use again">↻</button></li>`).join("");
}
function addHistory(item) {
  const h = store.get("history", []).filter((x) => x.url !== item.url);
  h.unshift(item); store.set("history", h.slice(0, 10)); renderHistory();
}
$("#history").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-i]"); if (!b) return;
  url.value = store.get("history", [])[b.dataset.i].url; syncInput(); url.focus();
});
$("#clear-history").addEventListener("click", () => { store.set("history", []); renderHistory(); });
renderHistory();

// paste a link anywhere on the page
document.addEventListener("paste", (e) => {
  if (document.activeElement === url) return;
  const t = e.clipboardData.getData("text").trim();
  if (/^https?:\/\//i.test(t)) { url.value = t; syncInput(); url.focus(); }
});
