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
const parseLinks = (text) => [...new Set(
  text.split(/[\s,]+/).map((x) => x.trim()).filter((x) => /^(https?:\/\/\S+|([\w-]+\.)+[a-z]{2,}(\/\S*)?)$/i.test(x))
)];
function syncInput() {
  url.style.height = "auto";
  url.style.height = Math.min(url.scrollHeight, 220) + "px";
  url.style.whiteSpace = url.value.includes("\n") ? "pre" : "nowrap";
  const n = parseLinks(url.value).length;
  $("#count").textContent = `${n} links`;
  $("#count").classList.toggle("hidden", n < 2);
  $("#clear").classList.toggle("hidden", !url.value);
  go.disabled = busy || !n;
}
url.addEventListener("input", syncInput);
url.addEventListener("blur", () => { url.scrollLeft = 0; });
url.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#form").requestSubmit(); }
});
$("#clear").addEventListener("click", () => { url.value = ""; syncInput(); url.focus(); });
$("#paste").addEventListener("click", async () => {
  try { url.value = (await navigator.clipboard.readText()).trim(); syncInput(); if (url.value) $("#form").requestSubmit(); }
  catch { toast("clipboard access was blocked — paste manually"); }
});

let toastT;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 3500);
}

// ---------- api ----------
async function api(path, body) {
  const r = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `error ${r.status}`);
  return j;
}

const fmtDur = (s) => {
  if (!s) return ""; s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const shortUrl = (u) => u.replace(/^https?:\/\/(www\.)?/, "").slice(0, 80);
const show = (id) => ["#result", "#playlist", "#batch"].forEach((x) => $(x).classList.toggle("hidden", x !== id));

function setStatus(text, cls = "", pct = null, el = "#status", fill = "#fill") {
  const s = $(el); s.className = "status " + cls; s.innerHTML = text;
  const f = $(fill);
  if (pct === null) f.classList.add("indet"); else { f.classList.remove("indet"); f.style.width = pct + "%"; }
}
function triggerDownload(href) {
  const a = document.createElement("a"); a.href = href; a.download = ""; document.body.appendChild(a); a.click(); a.remove();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- submit ----------
let busy = false;
function setBusy(b) { busy = b; go.classList.toggle("busy", b); syncInput(); }

$("#form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const links = parseLinks(url.value);
  if (!links.length || busy) return;
  setBusy(true);
  try {
    if (links.length > 1) await runBatch(links, `${links.length} links`, "snag");
    else await lookup(links[0], false);
  } finally { setBusy(false); }
});

async function lookup(link, wholePlaylist) {
  show("#result");
  $("#thumb").classList.add("none"); $("#title").textContent = link; $("#byline").textContent = "";
  $("#load-playlist").classList.add("hidden");
  setStatus(wholePlaylist ? "loading playlist…" : "looking it up…");
  let info;
  try {
    info = await api("/api/info", { url: link, playlist: wholePlaylist });
  } catch (err) { return setStatus(esc(err.message), "err", 0); }

  if (info.type === "playlist") return showPlaylist(info, link);
  await runSingle(link, info);
}

// ---------- single ----------
async function runSingle(link, info) {
  try {
    if (info.is_live) throw new Error("live streams can't be downloaded — wait until it ends");
    if (info.thumbnail) { $("#thumb").src = info.thumbnail; $("#thumb").classList.remove("none"); }
    $("#title").textContent = info.title || "untitled";
    $("#byline").textContent = [info.service?.toLowerCase(), info.uploader, fmtDur(info.duration)].filter(Boolean).join(" · ");
    if (info.in_playlist) {
      const b = $("#load-playlist"); b.classList.remove("hidden");
      b.onclick = async () => { if (busy) return; setBusy(true); try { await lookup(link, true); } finally { setBusy(false); } };
    }
    const mode = info.has_video ? settings.mode : "audio";
    const { id } = await api("/api/download", { url: info.url || link, ...settings, mode });
    setStatus("starting…", "", 0);
    let job;
    for (;;) {
      await sleep(700);
      job = await api(`/api/jobs/${id}`);
      if (job.status === "error") throw new Error(job.error || "something went wrong");
      if (job.status === "done") break;
      if (job.status === "processing") setStatus("processing (ffmpeg)…");
      else if (job.status === "queued") setStatus("waiting in queue…");
      else setStatus(`downloading ${job.progress.toFixed(0)}%${job.speed ? " · " + esc(job.speed) : ""}${job.eta ? " · " + esc(job.eta) + " left" : ""}`, "", job.progress);
    }
    const href = `/api/jobs/${id}/file`;
    setStatus(`ready — <a href="${href}" download>save ${esc(job.filename)}</a>`, "ok", 100);
    triggerDownload(href);
    addHistory({ title: info.title || link, url: link, mode, when: Date.now() });
  } catch (err) {
    setStatus(esc(err.message), "err", 0);
  }
}

// ---------- playlist picker ----------
let plEntries = [], plInfo = null, plLink = "";
function showPlaylist(info, link) {
  plInfo = info; plEntries = info.entries; plLink = link;
  show("#playlist");
  $("#pl-title").textContent = info.title;
  $("#pl-byline").textContent = [info.service?.toLowerCase().replace(/tab$/, ""), info.uploader, `${info.entries.length} items`].filter(Boolean).join(" · ");
  $("#pl-note").textContent = info.truncated ? `showing the first ${info.limit} — the server's batch limit` : "";
  $("#pl-list").innerHTML = plEntries.map((e, i) => `
    <li data-i="${i}">
      <input type="checkbox" checked aria-label="select">
      ${e.thumbnail ? `<img src="${esc(e.thumbnail)}" alt="" loading="lazy">` : ""}
      <span class="t">${esc(e.title)}${e.uploader && e.uploader !== info.uploader ? `<small>${esc(e.uploader)}</small>` : ""}</span>
      <span class="d">${fmtDur(e.duration)}</span>
    </li>`).join("");
  $("#pl-all").checked = true;
  syncPicker();
}
const picked = () => [...$("#pl-list").querySelectorAll("li")].filter((li) => li.querySelector("input").checked).map((li) => plEntries[li.dataset.i]);
function syncPicker() {
  const n = picked().length;
  $("#pl-go").textContent = n ? `download ${n} ${n === 1 ? "item" : "items"}${n > 1 ? " (.zip)" : ""}` : "nothing selected";
  $("#pl-go").disabled = !n || busy;
  $("#pl-all").checked = n === plEntries.length;
  $("#pl-all").indeterminate = n > 0 && n < plEntries.length;
}
$("#pl-list").addEventListener("click", (e) => {
  const li = e.target.closest("li"); if (!li) return;
  if (e.target.tagName !== "INPUT") { const c = li.querySelector("input"); c.checked = !c.checked; }
  syncPicker();
});
$("#pl-all").addEventListener("change", (e) => {
  $("#pl-list").querySelectorAll("input").forEach((c) => (c.checked = e.target.checked)); syncPicker();
});
$("#pl-cancel").addEventListener("click", () => $("#playlist").classList.add("hidden"));
$("#pl-go").addEventListener("click", async () => {
  const sel = picked(); if (!sel.length || busy) return;
  setBusy(true);
  try { await runBatch(sel.map((e) => e.url), plInfo.title, plInfo.title, sel, plLink); }
  finally { setBusy(false); }
});

// ---------- batch ----------
const ICON = { queued: "·", downloading: "↓", processing: "⚙", done: "✓", error: "✕" };
async function runBatch(links, title, zipName, entries = null, historyUrl = null) {
  show("#batch");
  $("#b-title").textContent = title;
  $("#b-byline").textContent = `${links.length} ${links.length === 1 ? "item" : "items"} · ${settings.mode}`;
  $("#b-list").innerHTML = "";
  setStatus("starting…", "", 0, "#b-status", "#b-fill");
  try {
    const { id } = await api("/api/download", { urls: links, zip_name: zipName, ...settings });
    let job;
    for (;;) {
      await sleep(800);
      job = await api(`/api/jobs/${id}`);
      renderItems(id, job, entries);
      if (job.status === "error") throw new Error(job.error || "something went wrong");
      if (job.status === "done") break;
      const doneN = job.items.filter((i) => i.status === "done" || i.status === "error").length;
      const label = job.status === "zipping" ? "zipping everything up…"
        : `item ${Math.min(job.current + 1, links.length)} of ${links.length} · ${doneN} finished${job.speed ? " · " + esc(job.speed) : ""}`;
      setStatus(label, "", job.progress, "#b-status", "#b-fill");
    }
    const ok = job.items.filter((i) => i.status === "done").length, bad = job.items.length - ok;
    const href = `/api/jobs/${id}/file`;
    const what = links.length > 1 ? `save all (${esc(job.filename)})` : `save ${esc(job.filename)}`;
    setStatus(`${ok} of ${job.items.length} ready${bad ? ` · ${bad} failed` : ""} — <a href="${href}" download>${what}</a>`,
      bad ? "" : "ok", 100, "#b-status", "#b-fill");
    triggerDownload(href);
    addHistory({ title, url: historyUrl || links.join("\n"), mode: settings.mode, when: Date.now(), count: links.length });
  } catch (err) {
    setStatus(esc(err.message), "err", 0, "#b-status", "#b-fill");
  }
}

function renderItems(id, job, entries) {
  $("#b-list").innerHTML = job.items.map((it, i) => {
    const e = entries?.[i];
    const name = it.title || e?.title || shortUrl(it.url);
    const active = i === job.current && (it.status === "downloading" || it.status === "processing");
    const right = it.status === "done" ? `<a href="/api/jobs/${id}/file/${i}" download title="${esc(it.filename)}">save</a>` : "";
    const sub = it.status === "error" ? `<small class="err">${esc(it.error)}</small>`
      : active ? `<div class="mini"><div style="width:${it.progress}%"></div></div>` : "";
    return `<li class="${it.status}${active ? " active" : ""}"><span class="st">${ICON[it.status] || "·"}</span>
      <span class="t" title="${esc(it.url)}">${esc(name)}${sub}</span>${right}</li>`;
  }).join("");
}

// ---------- history ----------
function renderHistory() {
  const h = store.get("history", []);
  $("#history-wrap").classList.toggle("hidden", !h.length);
  $("#history").innerHTML = h.map((x, i) =>
    `<li><small>${x.mode === "audio" ? "♪" : x.mode === "mute" ? "🔇" : "▶"}</small><span title="${esc(x.url)}">${esc(x.title)}${x.count > 1 && !/^\d+ links$/.test(x.title) ? ` <small>(${x.count})</small>` : ""}</span>` +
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
  if (parseLinks(t).length) { e.preventDefault(); url.value = t; syncInput(); url.focus(); }
});

syncInput();
