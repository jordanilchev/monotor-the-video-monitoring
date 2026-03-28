'use strict';

// ── DOM refs ───────────────────────────────────────────────────────────────
const elUrl          = document.getElementById('stream-url');
const btnStart       = document.getElementById('btn-start');
const btnStop        = document.getElementById('btn-stop');
const statusPanel    = document.getElementById('status-panel');
const statusIcon     = document.getElementById('status-icon');
const statusText     = document.getElementById('status-text');
const statusSub      = document.getElementById('status-sub');
const video          = document.getElementById('video');
const canvas         = document.getElementById('canvas');
const ctx            = canvas.getContext('2d');
const mLastCheck     = document.getElementById('m-last-check');
const mLuma          = document.getElementById('m-luma');
const mDiff          = document.getElementById('m-diff');
const mCover         = document.getElementById('m-cover');
const mFrozen        = document.getElementById('m-frozen');
const mRectime       = document.getElementById('m-rectime');
const alertLog       = document.getElementById('alert-log');
const btnCopyLog     = document.getElementById('btn-copy-log');
const btnClearLog    = document.getElementById('btn-clear-log');
const btnResetConfig = document.getElementById('btn-reset-config');
const btnTestNotif   = document.getElementById('btn-test-notif');
const cfgInterval    = document.getElementById('cfg-interval');
const cfgFreezeMin   = document.getElementById('cfg-freeze-min');
const cfgMotion      = document.getElementById('cfg-motion-threshold');
const cfgMotionVal   = document.getElementById('cfg-motion-val');
const cfgCoverArea   = document.getElementById('cfg-cover-area');
const cfgCoverDur    = document.getElementById('cfg-cover-duration');
const cfgCoverVar    = document.getElementById('cfg-cover-variance');
const cfgCoverVarVal = document.getElementById('cfg-cover-var-val');
const cfgLowCpu      = document.getElementById('cfg-low-cpu');
const cfgNotif       = document.getElementById('cfg-notif');

// ── Constants ──────────────────────────────────────────────────────────────
const DEFAULTS = {
  interval: 1, freezeMin: 5, motionThreshold: 5,
  coverArea: 50, coverDuration: 30, coverVariance: 40,
  lowCpu: false, notif: false,
};
const COLS = 16, ROWS = 9;

// ── State ──────────────────────────────────────────────────────────────────
let hls             = null;
let checkTimer      = null;
let lastFrameData   = null;
let lastChangeTime  = null;   // last time motion was detected
let coverStartTime  = null;   // when cover condition first met
let monitoring      = false;
let retryCount      = 0;
const MAX_RETRIES   = 3;
let logEntries      = [];     // { time, level, msg }
let frameMediaTime  = null;   // last frame PTS from requestVideoFrameCallback

// ── Recording timestamp ────────────────────────────────────────────────────
// Parse the wall-clock start time encoded in evideo.bg filenames:
//   …_20260222_200022_96.mp4  →  2026-02-22T20:00:22
function parseRecordingStart(url) {
  const m = url.match(/(\d{8})_(\d{6})/);
  if (!m) return null;
  const [, d, t] = m;
  const iso = `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}T${t.slice(0,2)}:${t.slice(2,4)}:${t.slice(4,6)}`;
  const dt = new Date(iso);
  return isNaN(dt) ? null : dt;
}

function scheduleFrameCallback() {
  if (!video.requestVideoFrameCallback) return;
  video.requestVideoFrameCallback((_, meta) => {
    frameMediaTime = meta.mediaTime;
    if (monitoring) scheduleFrameCallback();
  });
}

// ── Settings ───────────────────────────────────────────────────────────────
function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem('fzd_settings') || '{}');
    return { ...DEFAULTS, ...saved };
  } catch { return { ...DEFAULTS }; }
}

function saveSettings() {
  const s = readSettings();
  localStorage.setItem('fzd_settings', JSON.stringify(s));
}

function readSettings() {
  return {
    interval:        Number(cfgInterval.value),
    freezeMin:       Number(cfgFreezeMin.value),
    motionThreshold: Number(cfgMotion.value),
    coverArea:       Number(cfgCoverArea.value),
    coverDuration:   Number(cfgCoverDur.value),
    coverVariance:   Number(cfgCoverVar.value),
    lowCpu:          cfgLowCpu.checked,
    notif:           cfgNotif.checked,
  };
}

function applySettings(s) {
  cfgInterval.value  = s.interval;
  cfgFreezeMin.value = s.freezeMin;
  cfgMotion.value    = s.motionThreshold;
  cfgMotionVal.textContent = s.motionThreshold;
  cfgCoverArea.value = s.coverArea;
  cfgCoverDur.value  = s.coverDuration;
  cfgCoverVar.value  = s.coverVariance;
  cfgCoverVarVal.textContent = s.coverVariance;
  cfgLowCpu.checked  = s.lowCpu;
  cfgNotif.checked   = s.notif;
}

cfgMotion.addEventListener('input', () => { cfgMotionVal.textContent = cfgMotion.value; saveSettings(); });
cfgCoverVar.addEventListener('input', () => { cfgCoverVarVal.textContent = cfgCoverVar.value; saveSettings(); });
[cfgInterval, cfgFreezeMin, cfgCoverArea, cfgCoverDur, cfgLowCpu, cfgNotif]
  .forEach(el => el.addEventListener('change', saveSettings));

btnResetConfig.addEventListener('click', () => { applySettings(DEFAULTS); saveSettings(); });

// ── Log ────────────────────────────────────────────────────────────────────
function addLog(msg, level = 'info') {
  const time = new Date().toLocaleTimeString();
  logEntries.push({ time, level, msg });
  const entry = document.createElement('div');
  entry.className = `log-entry ${level}`;
  entry.innerHTML = `<span class="log-time">${time}</span>${escHtml(msg)}`;
  alertLog.prepend(entry);
}

function escHtml(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

btnCopyLog.addEventListener('click', () => {
  const text = logEntries.map(e => `[${e.time}] [${e.level.toUpperCase()}] ${e.msg}`).join('\n');
  navigator.clipboard.writeText(text).catch(() => {});
});
btnClearLog.addEventListener('click', () => { alertLog.innerHTML = ''; logEntries = []; });

// ── Notifications ──────────────────────────────────────────────────────────
async function requestNotifPermission() {
  if (!('Notification' in window)) return false;
  if (Notification.permission === 'granted') return true;
  const p = await Notification.requestPermission();
  return p === 'granted';
}

async function sendNotif(title, body) {
  const s = readSettings();
  if (!s.notif) return;
  if (await requestNotifPermission()) {
    new Notification(title, { body, icon: '' });
  }
}

btnTestNotif.addEventListener('click', async () => {
  if (await requestNotifPermission()) {
    sendNotif('Test Notification', 'Notifications are working!');
  } else {
    addLog('Notification permission denied', 'warn');
  }
});

// ── Status helpers ─────────────────────────────────────────────────────────
function setStatus(state, icon, text, sub = '') {
  statusPanel.className = `status-${state}`;
  statusIcon.textContent = icon;
  statusText.textContent = text;
  statusSub.textContent  = sub;
}

// ── Detection ──────────────────────────────────────────────────────────────
function computeLuminance(data) {
  let sum = 0;
  const len = data.length;
  for (let i = 0; i < len; i += 4) sum += (data[i] + data[i+1] + data[i+2]) / 3;
  return sum / (len / 4);
}

function computeDiff(a, b) {
  let sum = 0;
  const len = a.length;
  for (let i = 0; i < len; i += 4) {
    sum += (Math.abs(a[i]-b[i]) + Math.abs(a[i+1]-b[i+1]) + Math.abs(a[i+2]-b[i+2])) / 3;
  }
  return sum / (len / 4);
}

function computeCoverRatio(data, w, h, varianceThreshold) {
  const cellW = w / COLS, cellH = h / ROWS;
  let covered = 0;
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const x0 = Math.floor(col * cellW), y0 = Math.floor(row * cellH);
      const x1 = Math.floor((col+1) * cellW), y1 = Math.floor((row+1) * cellH);
      let ls = 0, ls2 = 0, n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          const luma = 0.299*data[i] + 0.587*data[i+1] + 0.114*data[i+2];
          ls += luma; ls2 += luma*luma; n++;
        }
      }
      if (n === 0) continue;
      const mean = ls / n;
      const variance = (ls2 / n) - (mean * mean);
      if (variance < varianceThreshold) covered++;
    }
  }
  return covered / (COLS * ROWS);
}

function checkFrame() {
  if (video.readyState < 2) return;

  const s = readSettings();

  // Canvas size (low-cpu mode)
  const W = s.lowCpu ? 160 : 320;
  const H = s.lowCpu ? 90  : 180;
  if (canvas.width !== W)  canvas.width  = W;
  if (canvas.height !== H) canvas.height = H;

  ctx.drawImage(video, 0, 0, W, H);
  let imageData;
  try {
    imageData = ctx.getImageData(0, 0, W, H);
  } catch (e) {
    addLog(`CORS/SecurityError: canvas read blocked — ${e.message}`, 'alert');
    return;
  }
  const data = imageData.data;
  const now  = Date.now();

  // ── 1. Luminance (no-signal) ─────────────────────────────────────────────
  const luma = computeLuminance(data);

  // ── 2. Motion diff (freeze) ──────────────────────────────────────────────
  let diff = null;
  if (lastFrameData && lastFrameData.length === data.length) {
    diff = computeDiff(lastFrameData, data);
    if (diff > s.motionThreshold) lastChangeTime = now;
  } else {
    lastChangeTime = now;
  }
  lastFrameData = new Uint8ClampedArray(data);

  const frozenMs  = lastChangeTime ? now - lastChangeTime : 0;
  const frozenMin = frozenMs / 60000;

  // ── 3. Cover detection ───────────────────────────────────────────────────
  const coverRatio = computeCoverRatio(data, W, H, s.coverVariance);
  const coverAreaFrac = s.coverArea / 100;
  if (coverRatio >= coverAreaFrac) {
    if (!coverStartTime) coverStartTime = now;
  } else {
    coverStartTime = null;
  }
  const coverDurSec = coverStartTime ? (now - coverStartTime) / 1000 : 0;

  // ── Update metrics ───────────────────────────────────────────────────────
  mLastCheck.textContent = new Date().toLocaleTimeString();
  mLuma.textContent      = luma.toFixed(1);
  mDiff.textContent      = diff !== null ? diff.toFixed(2) : '—';
  mCover.textContent     = (coverRatio * 100).toFixed(1) + '%';
  mFrozen.textContent    = (frozenMs / 1000).toFixed(0) + 's';

  const mediaTime = frameMediaTime !== null ? frameMediaTime : video.currentTime;
  const recStart  = parseRecordingStart(elUrl.value);
  if (recStart && mediaTime) {
    const wallTime = new Date(recStart.getTime() + mediaTime * 1000);
    mRectime.textContent = wallTime.toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } else {
    mRectime.textContent = mediaTime ? new Date(mediaTime * 1000).toISOString().slice(11, 19) : '—';
  }

  // ── Determine status (cover > freeze > black-frame) ──────────────────────
  if (coverStartTime && coverDurSec >= s.coverDuration) {
    // CAMERA COVERED
    setStatus('covered', '🎥', '🚨 CAMERA COVERED',
      `${(coverRatio*100).toFixed(0)}% of frame covered for ${coverDurSec.toFixed(0)}s`);
    addLog(`CAMERA COVERED — ${(coverRatio*100).toFixed(0)}% covered, ${coverDurSec.toFixed(0)}s`, 'alert');
    sendNotif('🚨 Camera Covered', `${(coverRatio*100).toFixed(0)}% of frame covered for ${coverDurSec.toFixed(0)}s`);
  } else if (coverStartTime && coverDurSec > 0) {
    setStatus('warn', '🎥', 'Possible Camera Cover',
      `${(coverRatio*100).toFixed(0)}% covered for ${coverDurSec.toFixed(0)}s (threshold: ${s.coverDuration}s)`);
  } else if (luma < 20) {
    // NO SIGNAL
    setStatus('dark', '⬛', '🚨 NO SIGNAL',
      `Average luminance: ${luma.toFixed(1)} (threshold: 20)`);
    addLog(`NO SIGNAL — luminance ${luma.toFixed(1)}`, 'alert');
    sendNotif('🚨 No Signal', `Stream luminance dropped to ${luma.toFixed(1)}`);
  } else if (frozenMin >= s.freezeMin) {
    // FROZEN
    setStatus('frozen', '🥶', '🚨 FROZEN / NO MOVEMENT',
      `No movement for ${frozenMin.toFixed(1)} min`);
    addLog(`FROZEN — no movement for ${frozenMin.toFixed(1)} min`, 'alert');
    sendNotif('🚨 Stream Frozen', `No movement detected for ${frozenMin.toFixed(1)} minutes`);
  } else if (frozenMin > s.freezeMin * 0.7) {
    // Approaching freeze threshold
    setStatus('warn', '⚠️', 'Approaching Freeze Threshold',
      `No movement for ${frozenMin.toFixed(1)} min (threshold: ${s.freezeMin} min)`);
  } else {
    // OK
    setStatus('ok', '✅', 'Stream OK', `Last checked: ${new Date().toLocaleTimeString()}`);
  }
}

// ── Stream loading ─────────────────────────────────────────────────────────
function startMonitoring() {
  const url = elUrl.value.trim();
  if (!url) { addLog('Please enter a stream URL', 'warn'); return; }

  stopMonitoring();
  retryCount  = 0;
  monitoring  = true;
  lastFrameData  = null;
  lastChangeTime = null;
  coverStartTime = null;
  frameMediaTime = null;

  btnStart.disabled = true;
  btnStop.disabled  = false;
  setStatus('idle', '⏳', 'Connecting…', url);
  addLog(`Starting stream: ${url}`, 'info');

  loadStream(url);
}

function loadStream(url) {
  // Route archive.evideo.bg through the local CORS proxy so canvas.getImageData() works
  if (/^https?:\/\/archive\.evideo\.bg/i.test(url)) {
    url = 'http://localhost:8788' + url.replace(/^https?:\/\/[^/]+/, '');
  }
  const isHls = url.includes('.m3u8') || url.includes('hls');

  if (typeof Hls !== 'undefined' && Hls.isSupported() && isHls) {
    hls = new Hls({ enableWorker: true });
    hls.loadSource(url);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      video.play().catch(e => addLog(`Autoplay blocked: ${e.message} — click the video to start`, 'warn'));
    });
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (data.fatal) {
        handleStreamError(`HLS fatal error: ${data.type} / ${data.details}`);
      }
    });
  } else {
    // Native HLS (Safari) or direct video
    video.src = url;
    video.play().catch(e => addLog(`Autoplay blocked: ${e.message} — click the video to start`, 'warn'));
  }

  video.addEventListener('loadeddata', onVideoReady, { once: true });
  video.addEventListener('error', onVideoError);
}

function onVideoReady() {
  addLog('Stream loaded — monitoring started', 'ok');
  setStatus('ok', '✅', 'Stream OK', 'Monitoring active');
  const s = readSettings();
  checkTimer = setInterval(checkFrame, s.interval * 1000);
  scheduleFrameCallback();
}

function onVideoError() {
  const msg = video.error ? video.error.message : 'Unknown video error';
  handleStreamError(`Video error: ${msg}`);
}

function handleStreamError(msg) {
  if (!monitoring) return;
  addLog(msg, 'alert');
  if (retryCount < MAX_RETRIES) {
    retryCount++;
    const delay = 30;
    addLog(`Retrying in ${delay}s… (attempt ${retryCount}/${MAX_RETRIES})`, 'warn');
    setStatus('warn', '🔄', `Connection error — retrying (${retryCount}/${MAX_RETRIES})`, msg);
    clearInterval(checkTimer);
    setTimeout(() => {
      if (monitoring) {
        if (hls) { hls.destroy(); hls = null; }
        loadStream(elUrl.value.trim());
      }
    }, delay * 1000);
  } else {
    setStatus('error', '❌', 'Stream Unavailable', msg);
    addLog(`Max retries reached — stopped`, 'alert');
    sendNotif('❌ Stream Unavailable', msg);
    stopMonitoring(false);
  }
}

function stopMonitoring(resetStatus = true) {
  monitoring = false;
  clearInterval(checkTimer);
  checkTimer = null;
  if (hls) { hls.destroy(); hls = null; }
  video.src         = '';
  video.removeEventListener('error', onVideoError);
  btnStart.disabled = false;
  btnStop.disabled  = true;
  if (resetStatus) setStatus('idle', '⏸', 'Idle — enter a URL to begin');
}

// ── Handle paused / stalled video ─────────────────────────────────────────
video.addEventListener('pause', () => {
  if (monitoring) {
    video.play().catch(() => {});
  }
});
video.addEventListener('stalled', () => {
  if (monitoring) addLog('Stream stalled', 'warn');
});
video.addEventListener('ended', () => {
  if (monitoring) addLog('Stream ended unexpectedly', 'warn');
});

// ── Controls ───────────────────────────────────────────────────────────────
btnStart.addEventListener('click', startMonitoring);
btnStop.addEventListener('click', () => { stopMonitoring(); addLog('Monitoring stopped by user', 'info'); });

document.getElementById('btn-sample').addEventListener('click', () => {
  elUrl.value = document.querySelector('.sample-url-label').textContent.trim();
  elUrl.focus();
});

elUrl.addEventListener('keydown', e => { if (e.key === 'Enter') startMonitoring(); });

// ── Init ───────────────────────────────────────────────────────────────────
(function init() {
  if (!('Notification' in window)) cfgNotif.disabled = true;
  applySettings(loadSettings());
  addLog('Stream Freeze Detector ready', 'info');

  const params = new URLSearchParams(location.search);
  const urlParam = params.get('url');
  const tParam   = params.get('t');
  if (urlParam) {
    elUrl.value = urlParam;
    if (tParam) {
      const seekTo = Number(tParam);
      video.addEventListener('loadedmetadata', () => { video.currentTime = seekTo; }, { once: true });
    }
    startMonitoring();
  }
})();
