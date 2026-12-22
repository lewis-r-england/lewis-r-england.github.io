// Nose face eyes
// Two animated eyes for a phone standing (screen towards the nose) behind the 3D-printed nose.
// They blink and glance around, squint happily when tapped, and with camera permission
// follow people's faces, taking turns between several people, and blink when the person they're watching blinks.

"use strict";

// Face tracking: Google's MediaPipe Face Mesh, loaded from the jsDelivr CDN only when the camera is turned on.
// It finds up to four faces and gives points around each person's eyes, used to aim at them and to spot blinks.
const MEDIAPIPE = "https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4.1633559619/";

// Nose outline seen from the front: [height above desk, left edge, right edge] in mm,
// relative to the phone's centre line. Measured from the printed model.
const NOSE = [[40,-23.95,23.92],[41,-25.79,25.76],[42,-26.66,26.63],[43,-27.29,27.26],[44,-27.65,27.62],[45,-27.81,27.78],[46,-27.75,27.72],[47,-27.27,27.24],[48,-26.69,26.66],[49,-26.12,26.09],[50,-25.6,25.58],[52,-24.71,24.68],[55,-23.46,23.43],[58,-22.3,22.27],[60,-21.54,21.52],[63,-20.53,20.51],[65,-19.94,19.92],[68,-19.15,19.13],[70,-18.68,18.66],[73,-18.07,18.05],[75,-17.7,17.68],[78,-17.17,17.15],[80,-16.85,16.83],[83,-16.33,16.31],[85,-15.99,15.97],[88,-15.4,15.38],[90,-14.94,14.91],[93,-14.03,14.01],[95,-13.4,13.38],[98,-12.6,12.58],[100,-11.88,11.85],[102,-10.6,10.58],[104,-8.9,8.88],[105,-8.26,8.23],[108,-7.4,7.37],[110,-6.92,6.89],[113,-6.25,6.22],[115,-5.68,5.66],[117,-4.92,4.9],[118,-4.13,4.11],[119,-1.79,1.77]];
const COLUMN = 19.16; // half-width of the upright under the nose

const DEFAULTS = {
  eyeZ: 115,        // eye centre height above the desk (mm)
  eyeGap: 38,       // centre-to-centre spacing (mm)
  eyeW: 17,         // eye width (mm)
  iris: 0.62,
  irisC: "#6b4423",
  bg: "#000000",
  sleepy: true,
  showGuide: true,
  topZ: 156.7,      // height of the top of the screen above the desk (mm)
  scrW: 63.6,       // physical screen width (mm), Pixel 6a
  follow: true,
  dwell: 3,         // seconds on each person
  gain: 1,
  showPeek: false
};
const IRIS_COLOURS = ["#6b4423", "#8a6a2f", "#4f7a3a", "#3f7fb8", "#7d8a93", "#2a2018"];
const BG_COLOURS = ["#000000", "#f1d3bd", "#d8a98a", "#a8744f", "#6b4630", "#2b2f3a"];
const STORE = "noseface.v1";

// ---------- settings ----------

let S = { ...DEFAULTS };
try {
  const saved = JSON.parse(localStorage.getItem(STORE) || "null");
  if (saved && typeof saved === "object") {
    for (const k in DEFAULTS) if (k in saved && typeof saved[k] === typeof DEFAULTS[k]) S[k] = saved[k];
  }
} catch (e) { /* storage unavailable: use defaults */ }

function save() {
  try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (e) { /* ignore */ }
}

// ---------- elements ----------

const $ = id => document.getElementById(id);
const stage = $("stage"), guide = $("guide"), sheet = $("sheet"), hint = $("hint"), live = $("live");
const eyes = [["eyeL", -1], ["eyeR", 1]].map(([id, side]) => {
  const el = $(id);
  return {
    side, el,
    iris: el.querySelector(".iris"),
    upper: el.querySelector(".lid.upper"),
    lower: el.querySelector(".lid.lower"),
    rx: 0, ry: 0, ri: 0
  };
});

// ---------- layout: millimetres to pixels ----------

let pxmm = 6.47; // CSS pixels per millimetre

function layout() {
  pxmm = innerWidth / S.scrW;
  const X = mm => innerWidth / 2 + mm * pxmm;   // mm from centre line -> px
  const Y = z => (S.topZ - z) * pxmm;             // height above desk -> px from top

  document.documentElement.style.setProperty("--bg", S.bg);

  for (const e of eyes) {
    e.rx = S.eyeW / 2 * pxmm;
    e.ry = e.rx * 0.74;
    e.ri = e.ry * S.iris * 1.25;
    const s = e.el.style;
    s.left = X(e.side * S.eyeGap / 2) + "px";
    s.top = Y(S.eyeZ) + "px";
    s.width = e.rx * 2 + "px";
    s.height = e.ry * 2 + "px";
    s.setProperty("--w", e.rx * 2 + "px");
    s.setProperty("--iris", e.ri * 2 + "px");
    s.setProperty("--irisColour", S.irisC);
  }

  // nose outline, drawn with a CSS clip-path
  const pts = [[-COLUMN, 0], [-COLUMN, 40], ...NOSE.map(([z, l]) => [l, z]),
               ...[...NOSE].reverse().map(([z, , r]) => [r, z]), [COLUMN, 40], [COLUMN, 0]];
  guide.style.clipPath = "polygon(" + pts.map(([x, z]) => `${X(x).toFixed(1)}px ${Y(z).toFixed(1)}px`).join(",") + ")";
  guide.hidden = !(S.showGuide && sheet.classList.contains("open"));
}

// ---------- behaviour ----------

const now = () => performance.now();
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

let look = { x: 0, y: 0 }, want = { x: 0, y: 0 }, nextLook = 0;
let blinkStart = -1, nextBlink = now() + 1500;
let happyUntil = 0, surpriseUntil = 0, lastSeen = now();
let openness = 1, smile = 0;
let target = null; // gaze from the camera {x, y}, or null

function mood(t) {
  if (t < surpriseUntil) return "surprised";
  if (t < happyUntil) return "happy";
  if (S.sleepy && !sheet.classList.contains("open")) {
    const idle = t - lastSeen;
    if (idle > 240000) return "asleep";
    if (idle > 90000) return "sleepy";
  }
  return "idle";
}

function wake(t, wasAsleep) {
  if (wasAsleep) { surpriseUntil = t + 900; happyUntil = t + 2400; blinkStart = -1; }
}

function frame() {
  const t = now(), m = mood(t);

  // where to look
  if (target && m !== "asleep") {
    want = { x: target.x, y: target.y };
    nextLook = t + 1500;
  } else if (t > nextLook && m !== "asleep") {
    want = Math.random() < 0.35 ? { x: 0, y: 0 }
         : { x: (Math.random() * 2 - 1) * 0.9, y: (Math.random() * 2 - 1) * 0.6 };
    if (m === "sleepy") want.y = Math.max(want.y, 0.4);
    nextLook = t + (reduceMotion ? 6000 : 900 + Math.random() * (m === "sleepy" ? 5000 : 3200));
  }
  const ease = reduceMotion ? 0.06 : (target ? 0.3 : 0.22);
  look.x += (want.x - look.x) * ease;
  look.y += (want.y - look.y) * ease;

  // blinking
  if (t > nextBlink && blinkStart < 0) {
    blinkStart = t;
    nextBlink = t + (m === "sleepy" ? 3500 : 1800) + Math.random() * 4500;
    if (Math.random() < 0.15) nextBlink = t + 260; // occasional double blink
  }
  let blink = 0;
  if (blinkStart >= 0) {
    const d = (t - blinkStart) / (m === "sleepy" ? 420 : 170);
    blink = d < 1 ? Math.sin(d * Math.PI) : 0;
    if (d >= 1) blinkStart = -1;
  }

  const wantOpen = { idle: 1, happy: 0.95, surprised: 1.12, sleepy: 0.45, asleep: 0 }[m];
  openness += (wantOpen - openness) * 0.12;
  smile += ((m === "happy" ? 1 : 0) - smile) * 0.18;

  for (const e of eyes) {
    const { rx, ry, ri } = e;
    const mx = rx - ri * 0.9, my = ry - ri * 0.9;
    const lx = Math.max(-1, Math.min(1, look.x)), ly = Math.max(-1, Math.min(1, look.y));
    e.iris.style.transform =
      `translate(${lx * mx * (1 - smile * 0.6)}px, ${ly * my * (1 - smile) - smile * ry * 0.35}px)`;
    const shut = Math.min(1, (1 - openness) + blink * openness);
    e.upper.style.transform = `translateY(${(shut * 1.15 - (1 - shut) * 0.12) * ry * 2}px)`;
    e.lower.style.transform = `translateY(${-smile * 0.85 * ry * 2}px)`;
  }

  requestAnimationFrame(frame);
}

// ---------- camera: find faces and take turns looking at each ----------

const camStatus = $("camStatus"), peek = $("peek"), pctx = peek.getContext("2d");
let video = null, stream = null, detector = null, camBusy = false, camOn = false;
let tracks = [], nextId = 1, currentId = null, currentSince = 0, lastFaceAt = 0, lastSend = 0;
const setStatus = text => { camStatus.textContent = text; };

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.crossOrigin = "anonymous";
    s.onload = resolve;
    s.onerror = () => reject(new Error("Could not load " + src));
    document.head.appendChild(s);
  });
}

async function startCamera() {
  if (camOn || camBusy || !S.follow) return;
  camBusy = true;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error("No camera"), { name: "NotFoundError" });
    setStatus("Asking for the camera…");
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false
    });
    video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    camOn = true;
    live.classList.add("on");

    if (!detector) {
      setStatus("Loading face finder…");
      await loadScript(MEDIAPIPE + "face_mesh.js");
      detector = new window.FaceMesh({ locateFile: file => MEDIAPIPE + file });
      detector.setOptions({ maxNumFaces: 4, refineLandmarks: true, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
      detector.onResults(onResults);
      await detector.initialize();
    }
    setStatus("Watching for faces.");
    loop();
  } catch (e) {
    stopCamera();
    const n = e && e.name;
    setStatus(n === "NotAllowedError" ? "Camera permission was refused, so the eyes look around on their own."
            : n === "NotFoundError" ? "No camera found, so the eyes look around on their own."
            : "The face finder couldn't start, so the eyes look around on their own.");
  } finally {
    camBusy = false;
  }
}

function stopCamera() {
  camOn = false;
  live.classList.remove("on");
  target = null;
  tracks = [];
  if (stream) { for (const tr of stream.getTracks()) tr.stop(); stream = null; }
  if (video) { video.srcObject = null; video = null; }
}

async function loop() {
  if (!camOn || !video) return;
  const t = now();
  if (t - lastSend > 50 && video.readyState >= 2) { // up to 20 checks a second, fast enough to catch blinks
    lastSend = t;
    try { await detector.send({ image: video }); } catch (e) { /* skip this frame */ }
  }
  if (camOn) requestAnimationFrame(loop);
}

// Landmark numbers in MediaPipe's face mesh
const EYE_R = { a: 33, b: 133, up: 159, down: 145, iris: 468 };   // the person's right eye
const EYE_L = { a: 362, b: 263, up: 386, down: 374, iris: 473 };  // the person's left eye
const BLINK_RATIO = 0.6;   // eye counts as shut below this fraction of its usual openness

function readFace(L, aspect) {
  const P = i => ({ x: L[i].x * aspect, y: L[i].y });             // undo the picture's squash for distances
  const dist = (i, j) => { const a = P(i), b = P(j); return Math.hypot(a.x - b.x, a.y - b.y); };
  const openness = e => dist(e.up, e.down) / (dist(e.a, e.b) || 1);
  const centre = e => L[e.iris] ? L[e.iris] : { x: (L[e.a].x + L[e.b].x) / 2, y: (L[e.a].y + L[e.b].y) / 2 };
  const r = centre(EYE_R), l = centre(EYE_L);
  let minX = 1, maxX = 0, minY = 1, maxY = 0;
  for (const p of L) { if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x; if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
  return {
    x: (r.x + l.x) / 2, y: (r.y + l.y) / 2,                       // between the eyes
    w: maxX - minX, h: maxY - minY, bx: (minX + maxX) / 2, by: (minY + maxY) / 2,
    ear: (openness(EYE_R) + openness(EYE_L)) / 2
  };
}

function onResults(results) {
  const t = now();
  const aspect = results.image && results.image.height ? results.image.width / results.image.height : 4 / 3;
  const faces = (results.multiFaceLandmarks || []).filter(L => L && L.length >= 468).map(L => readFace(L, aspect));

  // match each face to someone already being tracked (nearest centre), or start a new track
  const next = [];
  for (const f of faces) {
    let best = null, bestDist = Infinity;
    for (const tr of tracks) {
      if (next.includes(tr)) continue;
      const dist = Math.hypot(tr.x - f.x, tr.y - f.y);
      if (dist < bestDist && dist < Math.max(0.25, f.w * 1.5)) { bestDist = dist; best = tr; }
    }
    if (best) { Object.assign(best, f, { seen: t }); next.push(best); }
    else next.push({ ...f, id: nextId++, seen: t, base: f.ear, shut: false, openSince: t });
  }
  for (const tr of tracks) if (!next.includes(tr) && t - tr.seen < 700) next.push(tr); // ride out missed frames
  tracks = next;
  const visible = tracks.filter(tr => t - tr.seen < 700);

  // blink spotting: compare each person's eye openness with their own usual openness
  for (const tr of visible) {
    if (tr.seen !== t) continue;
    const ratio = tr.ear / (tr.base || tr.ear || 1);
    if (!tr.shut && ratio < BLINK_RATIO) {
      tr.shut = true;
      if (tr.id === currentId && t - tr.openSince > 150 && blinkStart < 0) { blinkStart = t; tr.flash = t; } // blink back
    } else if (tr.shut && ratio > BLINK_RATIO + 0.15) {
      tr.shut = false;
      tr.openSince = t;
    }
    if (!tr.shut) tr.base += (tr.ear - tr.base) * 0.08;             // learn their usual openness while eyes are open
  }

  if (visible.length) {
    const wasAsleep = ["asleep", "sleepy"].includes(mood(t));
    wake(t, wasAsleep || (t - lastFaceAt > 5000 && !sheet.classList.contains("open")));
    lastFaceAt = t;
    lastSeen = t;

    // stay on the current person; after the dwell time, move on to the next one
    let cur = visible.find(tr => tr.id === currentId);
    if (!cur || (visible.length > 1 && t - currentSince > S.dwell * 1000)) {
      const order = [...visible].sort((a, b) => a.id - b.id);
      const i = cur ? order.indexOf(cur) : -1;
      cur = order[(i + 1) % order.length];
      if (cur.id !== currentId) {
        currentId = cur.id;
        currentSince = t;
        if (Math.random() < 0.6 && blinkStart < 0) blinkStart = t; // blink as the eyes switch
      }
    }
    // Aim between the person's eyes. The front camera's picture isn't mirrored:
    // someone on your right is on the left of the frame.
    target = { x: (0.5 - cur.x) * 2 * S.gain, y: (cur.y - 0.5) * 2 * S.gain };
  } else {
    target = null;
    currentId = null;
  }

  // optional preview in settings, mirrored like a selfie
  if (!peek.hidden && results.image) {
    pctx.save();
    pctx.translate(peek.width, 0);
    pctx.scale(-1, 1);
    pctx.drawImage(results.image, 0, 0, peek.width, peek.height);
    pctx.restore();
    for (const tr of visible) {
      const isCur = tr.id === currentId, flashing = tr.flash && t - tr.flash < 250;
      pctx.lineWidth = 3;
      pctx.strokeStyle = flashing ? "#ffffff" : isCur ? "#ff8a65" : "rgba(255,255,255,0.7)";
      pctx.strokeRect((1 - tr.bx - tr.w / 2) * peek.width, (tr.by - tr.h / 2) * peek.height,
                      tr.w * peek.width, tr.h * peek.height);
      pctx.fillStyle = isCur ? "#ff8a65" : "#ffffff";
      pctx.beginPath();
      pctx.arc((1 - tr.x) * peek.width, tr.y * peek.height, 4, 0, Math.PI * 2);   // the point the eyes aim at
      pctx.fill();
    }
  }
}

// ---------- screen: full screen and keep awake ----------

let started = false, wakeLock = null;

async function keepAwake() {
  try {
    if ("wakeLock" in navigator && document.visibilityState === "visible") {
      wakeLock = await navigator.wakeLock.request("screen");
    }
  } catch (e) { /* not allowed: the phone's own screen timeout applies */ }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") stopCamera();
  else if (started) { keepAwake(); if (S.follow) startCamera(); }
});
addEventListener("pagehide", stopCamera);

// ---------- touch: tap = react, long-press = settings, drag eyes while settings are open ----------

let pressTimer = 0, down = null, dragging = false;
const toMM = ev => ({ x: ev.clientX / pxmm - S.scrW / 2, z: S.topZ - ev.clientY / pxmm });

stage.addEventListener("pointerdown", ev => {
  down = { x: ev.clientX, y: ev.clientY };
  if (sheet.classList.contains("open")) {
    const p = toMM(ev);
    if (Math.abs(Math.abs(p.x) - S.eyeGap / 2) < S.eyeW && Math.abs(p.z - S.eyeZ) < S.eyeW) {
      dragging = true;
      stage.setPointerCapture(ev.pointerId);
    }
    return;
  }
  clearTimeout(pressTimer);
  pressTimer = setTimeout(() => { down = null; openSheet(); }, 650);
});

stage.addEventListener("pointermove", ev => {
  if (dragging) {
    const p = toMM(ev);
    S.eyeZ = Math.round(Math.min(140, Math.max(95, p.z)) * 2) / 2;
    S.eyeGap = Math.round(Math.min(54, Math.max(24, Math.abs(p.x) * 2)) * 2) / 2;
    sync();
    layout();
    return;
  }
  if (down && Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 12) clearTimeout(pressTimer);
});

stage.addEventListener("pointerup", ev => {
  clearTimeout(pressTimer);
  if (dragging) { dragging = false; save(); return; }
  if (!down || sheet.classList.contains("open")) return;
  down = null;

  if (!started) {
    started = true;
    hint.style.opacity = "0";
    setTimeout(() => hint.remove(), 700);
    try {
      const p = document.documentElement.requestFullscreen?.({ navigationUI: "hide" });
      if (p) p.catch(() => {});
    } catch (e) { /* full screen not available */ }
    keepAwake();
    startCamera();
  }

  const t = now(), wasAsleep = ["asleep", "sleepy"].includes(mood(t));
  lastSeen = t;
  const p = toMM(ev);
  if (!target) {
    want = { x: Math.max(-1, Math.min(1, p.x / (S.scrW / 2))), y: Math.max(-0.8, Math.min(0.8, (S.eyeZ - p.z) / 40)) };
    nextLook = t + 1400;
  }
  if (wasAsleep) wake(t, true); else happyUntil = t + 1600;
  blinkStart = -1;
});

stage.addEventListener("pointercancel", () => { clearTimeout(pressTimer); dragging = false; });

// ---------- settings sheet ----------

const SLIDERS = ["eyeZ", "eyeGap", "eyeW", "iris", "topZ", "scrW", "dwell", "gain"];
const SWITCHES = ["sleepy", "showGuide", "follow", "showPeek"];

function format(k, v) {
  if (k === "iris") return Math.round(v * 100) + "%";
  if (k === "dwell") return (+v).toFixed(1) + " s";
  if (k === "gain") return (+v).toFixed(2) + "×";
  return (+v).toFixed(1).replace(/\.0$/, "");
}

function colourChips(id, list, key) {
  const box = $(id);
  box.innerHTML = list.map(c =>
    `<button class="chip" style="background:${c}" data-c="${c}" aria-label="Colour ${c}" aria-pressed="false"></button>`
  ).join("") + `<input type="color" aria-label="Custom colour">`;
  box.addEventListener("click", ev => {
    const c = ev.target.dataset && ev.target.dataset.c;
    if (!c) return;
    S[key] = c; sync(); layout(); save();
  });
  box.querySelector("input").addEventListener("input", ev => {
    S[key] = ev.target.value; sync(); layout(); save();
  });
}
colourChips("irisChips", IRIS_COLOURS, "irisC");
colourChips("bgChips", BG_COLOURS, "bg");

function sync() {
  for (const k of SLIDERS) {
    const el = $(k);
    el.value = S[k];
    el.nextElementSibling.textContent = format(k, S[k]);
  }
  for (const k of SWITCHES) $(k).checked = S[k];
  for (const [id, key] of [["irisChips", "irisC"], ["bgChips", "bg"]]) {
    const box = $(id);
    box.querySelectorAll(".chip").forEach(b =>
      b.setAttribute("aria-pressed", String(b.dataset.c.toLowerCase() === S[key].toLowerCase())));
    box.querySelector("input").value = S[key];
  }
  peek.hidden = !S.showPeek;
}

for (const k of SLIDERS) {
  $(k).addEventListener("input", ev => {
    S[k] = +ev.target.value;
    ev.target.nextElementSibling.textContent = format(k, S[k]);
    layout();
    save();
  });
}
for (const k of SWITCHES) {
  $(k).addEventListener("change", ev => {
    S[k] = ev.target.checked;
    sync(); layout(); save();
    if (k === "follow") {
      if (S.follow) startCamera();
      else { stopCamera(); setStatus("Camera off."); }
    }
  });
}

function openSheet() {
  sheet.classList.add("open");
  sync();
  layout();
  lastSeen = now();
}

$("done").addEventListener("click", () => { sheet.classList.remove("open"); layout(); lastSeen = now(); });
$("reset").addEventListener("click", () => { S = { ...DEFAULTS }; sync(); layout(); save(); });
addEventListener("resize", layout);

layout();
requestAnimationFrame(frame);
