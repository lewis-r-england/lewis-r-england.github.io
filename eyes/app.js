// Nose face eyes
// Two animated eyes for a phone standing (screen towards the nose) behind the 3D-printed nose.
// They blink and glance around, squint happily when tapped, and with camera permission
// follow people's faces, taking turns between several people. They copy the person they're
// watching: blinks, winks, and eyes held shut.
//
// All eyelid and iris movement is done with CSS transitions (see style.css). The browser runs
// those smoothly on its own, even while face tracking keeps the page busy, so JavaScript only
// switches classes on the eyes and says where the irises should point.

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
    s.setProperty("--h", e.ry * 2 + "px");
    s.setProperty("--iris", e.ri * 2 + "px");
    s.setProperty("--irisColour", S.irisC);
  }

  // nose outline, drawn with a CSS clip-path
  const pts = [[-COLUMN, 0], [-COLUMN, 40], ...NOSE.map(([z, l]) => [l, z]),
               ...[...NOSE].reverse().map(([z, , r]) => [r, z]), [COLUMN, 40], [COLUMN, 0]];
  guide.style.clipPath = "polygon(" + pts.map(([x, z]) => `${X(x).toFixed(1)}px ${Y(z).toFixed(1)}px`).join(",") + ")";
  guide.hidden = !(S.showGuide && sheet.classList.contains("open"));
  aimIrises();
}


// ---------- eye states: JavaScript decides, CSS animates ----------

const now = () => performance.now();
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (v, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, v));

// Reasons an eye is shut. Index 0 is the eye on the left of the screen, 1 the eye on the right.
const closedBy = { blink: [false, false], mirror: [false, false] };
let asleep = false, sleepy = false, happy = false, surprised = false;
let happyTimer = 0, surpriseTimer = 0, lastSeen = now();
let look = { x: 0, y: 0 }, target = null, nextLook = 0;

function refresh() {
  eyes.forEach((e, i) => {
    const c = e.el.classList;
    c.toggle("closed", asleep || closedBy.blink[i] || closedBy.mirror[i]);
    c.toggle("sleepy", sleepy && !asleep);
    c.toggle("happy", happy);
    c.toggle("surprised", surprised);
  });
  aimIrises();
}

// Point the irises. CSS eases them there, so updates can be few and far between.
function aimIrises() {
  for (const e of eyes) {
    const mx = e.rx - e.ri * 0.9, my = e.ry - e.ri * 0.9;
    const x = clamp(look.x) * mx * (happy ? 0.4 : 1);
    const y = happy ? -e.ry * 0.35 : clamp(look.y) * my;
    const tf = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    if (e.iris.style.transform !== tf) e.iris.style.transform = tf;
  }
}

function lookAt(x, y) { look = { x, y }; aimIrises(); }

// A blink: shut (85 ms in CSS), hold briefly, then open (170 ms in CSS).
function blink(which = [0, 1], hold = 50) {
  for (const i of which) closedBy.blink[i] = true;
  refresh();
  setTimeout(() => { for (const i of which) closedBy.blink[i] = false; refresh(); }, 85 + hold);
}

// Copying the person: an eye shuts when theirs does and opens when theirs does.
// Each copied blink stays shut long enough to read as a whole blink, even a very quick one.
const mirrorToken = [0, 0], mirrorAt = [0, 0];
function mirrorEye(i, shut) {
  if (shut) {
    mirrorToken[i]++;                       // cancels a reopen that hasn't happened yet
    if (!closedBy.mirror[i]) { closedBy.mirror[i] = true; mirrorAt[i] = now(); refresh(); }
  } else if (closedBy.mirror[i]) {
    const token = ++mirrorToken[i];
    const wait = Math.max(0, mirrorAt[i] + 140 - now());
    setTimeout(() => {
      if (mirrorToken[i] !== token) return;
      closedBy.mirror[i] = false;
      refresh();
    }, wait);
  }
}
function releaseMirror() { mirrorEye(0, false); mirrorEye(1, false); }

function setHappy(ms) {
  happy = true; refresh();
  clearTimeout(happyTimer);
  happyTimer = setTimeout(() => { happy = false; refresh(); }, ms);
}
function setSurprised(ms) {
  surprised = true; refresh();
  clearTimeout(surpriseTimer);
  surpriseTimer = setTimeout(() => { surprised = false; refresh(); }, ms);
}
function wake() {
  if (!asleep && !sleepy) return false;
  asleep = sleepy = false;
  refresh();
  setSurprised(800);
  setTimeout(() => setHappy(1400), 650);
  return true;
}

// Their own blinks, now and then, when nobody is being copied
function scheduleBlink() {
  const gap = (sleepy ? 3500 : 2000) + Math.random() * (target ? 7000 : 4500);
  setTimeout(() => {
    if (!asleep && !reduceMotion && !closedBy.mirror[0] && !closedBy.mirror[1]) {
      blink();
      if (Math.random() < 0.15) setTimeout(() => blink(), 320);   // occasional double blink
    }
    scheduleBlink();
  }, gap);
}

// Mood and idle glances, checked a few times a second
function tick() {
  const t = now();
  const open = sheet.classList.contains("open");
  const idle = t - lastSeen;
  const a = S.sleepy && !open && idle > 240000;
  const s = S.sleepy && !open && !a && idle > 90000;
  if (a !== asleep || s !== sleepy) { asleep = a; sleepy = s; if (asleep) releaseMirror(); refresh(); }

  if (!target && !asleep && t > nextLook) {
    const g = Math.random() < 0.35 ? { x: 0, y: 0 }
            : { x: (Math.random() * 2 - 1) * 0.9, y: (Math.random() * 2 - 1) * 0.6 };
    if (sleepy) g.y = Math.max(g.y, 0.4);
    lookAt(g.x, g.y);
    nextLook = t + (reduceMotion ? 6000 : 900 + Math.random() * (sleepy ? 5000 : 3200));
  }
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
  currentId = null;
  releaseMirror();
  if (stream) { for (const tr of stream.getTracks()) tr.stop(); stream = null; }
  if (video) { video.srcObject = null; video = null; }
}

async function loop() {
  if (!camOn || !video) return;
  const t = now();
  if (t - lastSend > 66 && video.readyState >= 2) { // about 15 checks a second
    lastSend = t;
    try { await detector.send({ image: video }); } catch (e) { /* skip this frame */ }
  }
  if (camOn) requestAnimationFrame(loop);
}

// Landmark numbers in MediaPipe's face mesh
const EYE_R = { a: 33, b: 133, up: 159, down: 145, iris: 468 };   // the person's right eye
const EYE_L = { a: 362, b: 263, up: 386, down: 374, iris: 473 };  // the person's left eye
const SHUT = 0.55;   // an eye counts as shut below this fraction of its usual openness…
const OPEN = 0.72;   // …and open again above this one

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
    earR: openness(EYE_R), earL: openness(EYE_L)
  };
}

// Follow one of the person's eyes: open/shut with hysteresis, against their own usual openness.
// Returns true when the state changes.
function updateEye(eye, ear) {
  const ratio = ear / (eye.base || ear || 1);
  let changed = false;
  if (!eye.shut && ratio < SHUT) { eye.shut = true; changed = true; }
  else if (eye.shut && ratio > OPEN) { eye.shut = false; changed = true; }
  if (!eye.shut && ratio > 0.8) eye.base += (ear - eye.base) * (ear > eye.base ? 0.2 : 0.05); // learn while open
  return changed;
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
    else next.push({ ...f, id: nextId++, seen: t,
                     right: { base: f.earR, shut: false }, left: { base: f.earL, shut: false } });
  }
  for (const tr of tracks) if (!next.includes(tr) && t - tr.seen < 700) next.push(tr); // ride out missed frames
  tracks = next;
  const visible = tracks.filter(tr => t - tr.seen < 700);

  // each person's eyes, open or shut
  for (const tr of visible) {
    if (tr.seen !== t) continue;
    if (updateEye(tr.right, tr.earR) && tr.right.shut) tr.flash = t;
    if (updateEye(tr.left, tr.earL) && tr.left.shut) tr.flash = t;
  }

  if (visible.length) {
    lastSeen = t;
    if (!wake() && t - lastFaceAt > 5000 && !sheet.classList.contains("open")) setHappy(1200); // someone arrived
    lastFaceAt = t;

    // stay on the current person; after the dwell time, move on to the next one
    // (but not while they have an eye shut, so a held wink or closed eyes gets copied)
    let cur = visible.find(tr => tr.id === currentId);
    const busy = cur && (cur.right.shut || cur.left.shut);
    if (!cur || (!busy && visible.length > 1 && t - currentSince > S.dwell * 1000)) {
      const order = [...visible].sort((a, b) => a.id - b.id);
      const i = cur ? order.indexOf(cur) : -1;
      cur = order[(i + 1) % order.length];
      if (cur.id !== currentId) {
        currentId = cur.id;
        currentSince = t;
        releaseMirror();
        if (Math.random() < 0.6) blink();                        // blink as the eyes switch
      }
    }

    // Copy them like a mirror: their right eye drives the eye on the right of the screen.
    if (!asleep) {
      mirrorEye(1, cur.right.shut);
      mirrorEye(0, cur.left.shut);
    }

    // Aim between their eyes. The front camera's picture isn't mirrored:
    // someone on your right is on the left of the frame.
    const tx = (0.5 - cur.x) * 2 * S.gain, ty = (cur.y - 0.5) * 2 * S.gain;
    target = target ? { x: target.x * 0.35 + tx * 0.65, y: target.y * 0.35 + ty * 0.65 } : { x: tx, y: ty };
    if (!asleep) lookAt(target.x, target.y);
  } else if (target || currentId !== null) {
    target = null;
    currentId = null;
    releaseMirror();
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

let pressTimer = 0, down = null, dragging = false, nudging = false;
const toMM = ev => ({ x: ev.clientX / pxmm - S.scrW / 2, z: S.topZ - ev.clientY / pxmm });

// Moving the eyes up or down without opening settings: drag vertically anywhere on the screen,
// or press volume / arrow keys where the device passes them to the page (phone volume buttons usually aren't).
const readout = document.createElement("div");
readout.id = "readout";
document.body.appendChild(readout);
let readoutTimer = 0;
function setEyeHeight(z) {
  S.eyeZ = Math.round(Math.min(140, Math.max(95, z)) * 2) / 2;
  layout();
  const diff = S.eyeZ - DEFAULTS.eyeZ;
  readout.textContent = diff === 0 ? "Eyes at default height"
                      : `Eyes ${Math.abs(diff).toFixed(1).replace(/\.0$/, "")} mm ${diff > 0 ? "higher" : "lower"}`;
  readout.classList.add("on");
  clearTimeout(readoutTimer);
  readoutTimer = setTimeout(() => readout.classList.remove("on"), 1200);
}

addEventListener("keydown", ev => {
  if (sheet.classList.contains("open")) return;
  const up = ["AudioVolumeUp", "VolumeUp", "ArrowUp", "PageUp"].includes(ev.key);
  const dn = ["AudioVolumeDown", "VolumeDown", "ArrowDown", "PageDown"].includes(ev.key);
  if (!up && !dn) return;
  ev.preventDefault();
  setEyeHeight(S.eyeZ + (up ? 0.5 : -0.5));
  save();
});

stage.addEventListener("pointerdown", ev => {
  down = { x: ev.clientX, y: ev.clientY, z: S.eyeZ };
  nudging = false;
  if (sheet.classList.contains("open")) {
    const p = toMM(ev);
    if (Math.abs(Math.abs(p.x) - S.eyeGap / 2) < S.eyeW && Math.abs(p.z - S.eyeZ) < S.eyeW) {
      dragging = true;
      stage.setPointerCapture(ev.pointerId);
    }
    return;
  }
  stage.setPointerCapture(ev.pointerId);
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
  if (!down) return;
  const dx = ev.clientX - down.x, dy = ev.clientY - down.y;
  if (!nudging && Math.hypot(dx, dy) > 12) {
    clearTimeout(pressTimer);
    if (Math.abs(dy) > Math.abs(dx) * 1.5) nudging = true;   // a vertical drag moves the eyes
  }
  if (nudging) setEyeHeight(down.z - dy / pxmm);             // 1 mm of finger = 1 mm of eyes
});

stage.addEventListener("pointerup", ev => {
  clearTimeout(pressTimer);
  if (dragging) { dragging = false; save(); return; }
  if (nudging) { nudging = false; down = null; save(); return; }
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

  const t = now();
  lastSeen = t;
  if (!wake()) setHappy(1600);
  if (!target) {
    const p = toMM(ev);
    lookAt(clamp(p.x / (S.scrW / 2)), clamp((S.eyeZ - p.z) / 40, -0.8, 0.8));
    nextLook = t + 1400;
  }
});

stage.addEventListener("pointercancel", () => {
  clearTimeout(pressTimer);
  if (dragging || nudging) save();
  dragging = nudging = false;
  down = null;
});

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
refresh();
setInterval(tick, 150);
scheduleBlink();
