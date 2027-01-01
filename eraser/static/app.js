'use strict';
(() => {
const $ = id => document.getElementById(id);
const view = $('view'), vctx = view.getContext('2d'), stage = $('stage');
const layer = document.createElement('canvas'), lctx = layer.getContext('2d');
const MAX_PIXELS = 24e6;
let work = null, wctx = null, original = null, fileName = 'photo';
let strokes = [], history = [], current = null, busy = false, comparing = false;
let edits = 0, savedEdit = 0;   // which version of the picture was last downloaded
let mode = 'brush';   // brush | lasso | unselect
let metadata = null;
const android = /Android/i.test(navigator.userAgent);
let scale = 1, tx = 0, ty = 0, fitScale = 1, hover = null;
let finger = null;   // where a touch is painting, for the magnifier
const pointers = new Map();
let pinch = null;

const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const ctx2 = c => { const x = c.getContext('2d', {willReadFrequently: true}); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high'; return x; };
// Pop-ups sit on top of the photo, so they fade on their own. Work in progress (ending in "…") stays.
const fadeTimers = {};
function fade(el, ms) {
  clearTimeout(fadeTimers[el.id]); el.classList.remove('gone');
  if (ms) fadeTimers[el.id] = setTimeout(() => el.classList.add('gone'), ms);
}
const status = (t, keep) => {
  const el = $('status'); el.textContent = t || '';
  fade(el, !t || keep || t.endsWith('…') ? 0 : t.length > 60 ? 7000 : 4000);
};

function buttons() {
  $('erase').disabled = $('quick').disabled = busy || !selected();
  $('undo').disabled = busy || !(strokes.length || history.length);
  $('snap').disabled = busy || !canSnap();
  $('compare').disabled = $('share').disabled = busy || !history.length;
  $('save').disabled = busy || !history.length || version() === savedEdit;
  $('fit').disabled = !work;
  $('reset').disabled = busy;
  $('reset').hidden = $('openbtn').hidden = $('help').hidden = !work;
}

const version = () => (history.length ? history[history.length - 1].id : 0);

function resize() {
  const d = window.devicePixelRatio || 1, r = stage.getBoundingClientRect();
  view.width = layer.width = Math.round(r.width * d);
  view.height = layer.height = Math.round(r.height * d);
  if (work) fit(); else draw();
}
function fit() {
  fitScale = Math.min(view.width / work.width, view.height / work.height) * 0.97;
  scale = fitScale; tx = (view.width - work.width * scale) / 2; ty = (view.height - work.height * scale) / 2;
  draw();
}
function zoomAt(x, y, factor) {
  const next = Math.min(Math.max(scale * factor, fitScale * 0.5), Math.max(fitScale * 12, 4));
  tx = x - (x - tx) * next / scale; ty = y - (y - ty) * next / scale; scale = next;
}
// The selection is a list of strokes applied in order: brush paint and lasso loops add to it,
// unselect strokes take away from what came before them.
function paintStroke(c, s, extra) {
  if (s.type === 'snap') { applySnap(c, s); return; }
  if (s.type === 'lasso') {
    c.beginPath();
    for (const [x, y] of s.pts) c.lineTo(x, y);
    c.closePath(); c.fill();
    if (!extra) return;
  }
  c.lineCap = c.lineJoin = 'round'; c.lineWidth = 2 * (s.r + extra);
  c.beginPath(); c.moveTo(s.pts[0][0], s.pts[0][1]);
  if (s.pts.length === 1) c.lineTo(s.pts[0][0] + 0.01, s.pts[0][1]);
  for (let i = 1; i < s.pts.length; i++) c.lineTo(s.pts[i][0], s.pts[i][1]);
  c.stroke();
}
/* ---------- recalculate: pull the selection's outline onto the edges in the photo ---------- */
// A snap is one more step in the list: clear a thin band along your new strokes, then put back
// the part of it that belongs inside the photo's edges. Undo takes it off like any stroke.
function applySnap(c, s, add = true, keep = s.keep) {
  c.save();
  c.globalCompositeOperation = 'destination-out'; c.drawImage(s.area, s.x, s.y, s.w, s.h);
  if (add) { c.globalCompositeOperation = 'lighter'; c.drawImage(keep, s.x, s.y, s.w, s.h); }
  c.restore();
}
function tint(mask, color) {
  const c = canvas(mask.width, mask.height), x = c.getContext('2d');
  x.drawImage(mask, 0, 0);
  x.globalCompositeOperation = 'source-in'; x.fillStyle = color; x.fillRect(0, 0, c.width, c.height);
  return c;
}
function boxMean(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const pass = (from, to, lines, len, step, stride) => {
    for (let l = 0; l < lines; l++) {
      const at = (i) => from[l * stride + Math.min(len - 1, Math.max(0, i)) * step];
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += at(i);
      for (let i = 0; i < len; i++) { to[l * stride + i * step] = sum / (2 * r + 1); sum += at(i + r + 1) - at(i - r); }
    }
  };
  pass(src, tmp, h, w, 1, w);
  pass(tmp, out, w, h, w, 1);
  return out;
}
// How strong the photo's edge is at each pixel, 0 to 255.
function edgeStrength(rgba, w, h) {
  const n = w * h, out = new Uint8Array(n);
  const soft = [0, 1, 2].map((c) => boxMean(Float32Array.from({ length: n }, (_, i) => rgba[i * 4 + c]), w, h, 2));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, l = x ? i - 1 : i, r = x < w - 1 ? i + 1 : i, u = y ? i - w : i, d = y < h - 1 ? i + w : i;
    let sum = 0;
    for (const c of soft) sum += (c[r] - c[l]) ** 2 + (c[d] - c[u]) ** 2;
    out[i] = Math.min(255, 1.5 * Math.sqrt(sum));
  }
  return out;
}

// The line a stroke drew, `extra` wider on each side. A lasso loop is closed and filled.
function outline(c, s, extra) {
  c.fillStyle = c.strokeStyle = '#000';
  c.lineCap = c.lineJoin = 'round'; c.lineWidth = 2 * (s.r + extra);
  c.beginPath();
  for (const [x, y] of s.pts) c.lineTo(x, y);
  if (s.pts.length === 1) c.lineTo(s.pts[0][0] + 0.01, s.pts[0][1]);
  if (s.type === 'lasso') { c.closePath(); c.fill(); }
  c.stroke();
}
// Re-decide a band of pixels along the outline, only near the new strokes. Selected and unselected
// grow into the band from what is certain, taking the flattest pixels first, so they meet on the
// photo's edges. Where there is no edge to find, they meet on a smoothed version of your own line.
function snapSelection() {
  let first = strokes.length;
  while (first && strokes[first - 1].type !== 'snap') first--;
  const fresh = strokes.slice(first);
  if (!fresh.length) return false;
  // A lasso has no width of its own, so it gets the reach of the brush at the size you have set.
  const radii = fresh.map(s => s.r || s.size).sort((a, b) => a - b), r = radii[radii.length >> 1];
  const reach = Math.max(6, Math.min(r * 0.7, Math.max(work.width, work.height) / 40));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of fresh) for (const [px, py] of s.pts) {
    x0 = Math.min(x0, px - s.r); y0 = Math.min(y0, py - s.r); x1 = Math.max(x1, px + s.r); y1 = Math.max(y1, py + s.r);
  }
  const pad = reach * 2;
  x0 = Math.max(0, Math.floor(x0 - pad)); y0 = Math.max(0, Math.floor(y0 - pad));
  x1 = Math.min(work.width, Math.ceil(x1 + pad)); y1 = Math.min(work.height, Math.ceil(y1 + pad));
  const bw = x1 - x0, bh = y1 - y0;
  if (bw < 4 || bh < 4) return false;
  const k = Math.min(1, Math.sqrt(1.5e6 / (bw * bh)));  // enough detail, without stalling a phone
  const w = Math.round(bw * k), h = Math.round(bh * k), n = w * h;
  const rect = () => {
    const c = canvas(w, h), g = ctx2(c);
    g.setTransform(w / bw, 0, 0, h / bh, -x0 * w / bw, -y0 * h / bh);
    return [c, g];
  };
  const [, sel] = rect();
  for (const s of strokes) {
    sel.globalCompositeOperation = s.type === 'unselect' ? 'destination-out' : 'source-over';
    sel.fillStyle = sel.strokeStyle = '#000';
    paintStroke(sel, s, 0);
  }
  const alpha = sel.getImageData(0, 0, w, h).data;
  const was = Uint8Array.from({length: n}, (_, i) => (alpha[i * 4 + 3] > 127 ? 1 : 0));
  const [, near] = rect();
  for (const s of fresh) outline(near, s, reach);
  const nearData = near.getImageData(0, 0, w, h).data;
  const band = Math.max(3, Math.round(reach * k));
  const around = (i, fn) => {
    const x = i % w;
    if (x > 0) fn(i - 1);
    if (x < w - 1) fn(i + 1);
    if (i >= w) fn(i - w);
    if (i < n - w) fn(i + w);
  };
  // Distance from the current outline; pixels within the band are up for grabs.
  const open = new Uint8Array(n);
  let front = [];
  for (let i = 0; i < n; i++) around(i, (j) => { if (was[j] !== was[i] && !open[i] && nearData[i * 4 + 3] > 127) { open[i] = 1; front.push(i); } });
  for (let step = 1; step < band && front.length; step++) {
    const next = [];
    for (const i of front) around(i, (j) => { if (!open[j] && nearData[j * 4 + 3] > 127) { open[j] = 1; next.push(j); } });
    front = next;
  }

  if (!open.some(Boolean)) return false;
  const [, pic] = rect();
  pic.drawImage(work, 0, 0);
  const edge = edgeStrength(pic.getImageData(0, 0, w, h).data, w, h);
  const rs = Math.max(2, band >> 1);
  const smooth = boxMean(boxMean(Float32Array.from(was), w, h, rs), w, h, rs);
  const label = Int8Array.from({ length: n }, (_, i) => (open[i] ? -1 : was[i]));
  const queue = Array.from({ length: 280 }, () => []);
  let level = 0;
  const offer = (j, side) => {
    if (label[j] !== -1) return;
    const cost = Math.min(279, Math.round(edge[j] + 24 * (side ? 1 - smooth[j] : smooth[j])));
    queue[cost].push(j * 2 + side);
    if (cost < level) level = cost;
  };
  for (let i = 0; i < n; i++) if (label[i] !== -1) around(i, (j) => offer(j, label[i]));
  while (level < queue.length) {
    const item = queue[level].pop();
    if (item === undefined) { level++; continue; }
    const j = item >> 1, side = item & 1;
    if (label[j] !== -1) continue;
    label[j] = side;
    around(j, (m) => offer(m, side));
  }

  // Soften by a pixel, then keep the change as one step that Undo can take back.
  const soft = boxMean(Float32Array.from({ length: n }, (_, i) => (label[i] === -1 ? was[i] : label[i])), w, h, 1);
  const area = new ImageData(w, h), keep = new ImageData(w, h);
  const touched = Uint8Array.from(open);
  for (let i = 0; i < n; i++) if (open[i]) around(i, (j) => { touched[j] = 1; });
  for (let i = 0; i < n; i++) {
    if (!touched[i]) continue;
    area.data[i * 4 + 3] = 255;
    keep.data[i * 4 + 3] = Math.round(soft[i] * 255);
  }
  const put = data => { const c = canvas(w, h); c.getContext('2d').putImageData(data, 0, 0); return c; };
  // Where this step left paint behind, so erasing knows which spot it belongs to.
  let bx0 = w, by0 = h, bx1 = -1, by1 = -1;
  for (let i = 0; i < n; i++) {
    if (keep.data[i * 4 + 3] <= 100) continue;
    const px = i % w, py = (i / w) | 0;
    bx0 = Math.min(bx0, px); bx1 = Math.max(bx1, px); by0 = Math.min(by0, py); by1 = Math.max(by1, py);
  }
  const box = bx1 < 0 ? null : {x0: x0 + bx0 / k, y0: y0 + by0 / k, x1: Math.min(work.width, x0 + (bx1 + 1) / k), y1: Math.min(work.height, y0 + (by1 + 1) / k)};
  const kept = put(keep);
  strokes.push({id: ++strokeId, type: 'snap', x: x0, y: y0, w: bw, h: bh, r: 0, pts: [], box, area: put(area), keep: kept, red: tint(kept, '#ff2d55')});
  return true;
}
const canSnap = () => strokes.length > 0 && strokes[strokes.length - 1].type !== 'snap' && selected();
async function recalculate() {
  if (busy || current || !work || !canSnap()) return;
  busy = true; hover = null; buttons();
  status('Snapping your edges to the photo…');
  await new Promise(res => requestAnimationFrame(() => setTimeout(res)));
  try {
    const done = snapSelection();
    status(done ? 'Edges recalculated. Undo to go back.' : '');
  } catch (e) {
    console.error(e); status('Could not recalculate those edges.');
  } finally {
    busy = false; draw(); buttons();
  }
}

// The part of adding stroke number i that later unselect strokes have left, as image bounds, or null.
function survivor(i) {
  const s = strokes[i];
  if (s.type === 'snap' && !s.box) return null;
  const b = bounds(s), w = b.x1 - b.x0, h = b.y1 - b.y0;
  if (w <= 0 || h <= 0) return null;
  if (!strokes.slice(i + 1).some(t => t.type === 'unselect' || t.type === 'snap')) return b;
  const k = Math.min(1, 512 / Math.max(w, h));
  const m = canvas(Math.ceil(w * k), Math.ceil(h * k)), x = ctx2(m);
  x.setTransform(k, 0, 0, k, -b.x0 * k, -b.y0 * k);
  if (s.type === 'snap') x.drawImage(s.keep, s.x, s.y, s.w, s.h); else paintStroke(x, s, 0);
  for (const t of strokes.slice(i + 1)) {
    x.globalCompositeOperation = 'destination-out';
    if (t.type === 'unselect') paintStroke(x, t, 1 / k);
    else if (t.type === 'snap') applySnap(x, t, false);   // what a later snap redid is counted as its own
  }
  const d = x.getImageData(0, 0, m.width, m.height).data;
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let p = 3, n = 0; p < d.length; p += 4, n++) {
    if (d[p] <= 100) continue;
    const px = n % m.width, py = (n / m.width) | 0;
    x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
  }
  if (x1 < 0) return null;
  return {x0: b.x0 + x0 / k, y0: b.y0 + y0 / k, x1: Math.min(b.x1, b.x0 + (x1 + 1) / k), y1: Math.min(b.y1, b.y0 + (y1 + 1) / k), strokes: [s]};
}
const survivors = () => strokes.map((s, i) => (s.type === 'unselect' ? null : survivor(i))).filter(Boolean);
// Cached, because buttons() asks often.
let selectedFor = '', selectedIs = false;
function selected() {
  const key = strokes.map(s => s.id).join();
  if (key !== selectedFor) { selectedFor = key; selectedIs = survivors().length > 0; }
  return selectedIs;
}

function draw() {
  vctx.setTransform(1, 0, 0, 1, 0, 0); vctx.clearRect(0, 0, view.width, view.height);
  if (!work) return;
  vctx.setTransform(scale, 0, 0, scale, tx, ty);
  vctx.drawImage(comparing ? original : work, 0, 0);
  if (comparing) return;
  lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.clearRect(0, 0, layer.width, layer.height);
  lctx.setTransform(scale, 0, 0, scale, tx, ty); lctx.strokeStyle = lctx.fillStyle = '#ff2d55';
  for (const s of current && current.type !== 'lasso' ? strokes.concat(current) : strokes) {
    if (s.type === 'snap') { applySnap(lctx, s, true, s.red); continue; }
    const off = s.type === 'unselect';
    lctx.globalCompositeOperation = off ? 'destination-out' : 'source-over';
    paintStroke(lctx, s, off ? 1 / scale : 0);
  }
  lctx.globalCompositeOperation = 'source-over';
  vctx.setTransform(1, 0, 0, 1, 0, 0); vctx.globalAlpha = 0.55; vctx.drawImage(layer, 0, 0); vctx.globalAlpha = 1;
  const d = window.devicePixelRatio || 1;
  if (current && current.type === 'lasso') {   // open loop: faint fill, dashed line back to the start
    vctx.setTransform(scale, 0, 0, scale, tx, ty);
    vctx.fillStyle = 'rgba(255,45,85,.25)'; paintStroke(vctx, current, 0);
    const trace = () => { vctx.beginPath(); for (const [x, y] of current.pts) vctx.lineTo(x, y); vctx.closePath(); };
    vctx.lineJoin = 'round'; trace();
    vctx.strokeStyle = '#000'; vctx.lineWidth = 3.5 * d / scale; vctx.stroke();
    vctx.setLineDash([6 * d / scale, 4 * d / scale]); vctx.strokeStyle = '#fff'; vctx.lineWidth = 2 * d / scale; vctx.stroke();
    vctx.setLineDash([]); vctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  const ring = mode === 'unselect' && current ? current.pts[current.pts.length - 1] : null;
  const at = ring ? [ring[0] * scale + tx, ring[1] * scale + ty] : (mode === 'lasso' ? null : hover);
  if (at && !busy) {
    const r = Number($('size').value) / 2 * (window.devicePixelRatio || 1);
    vctx.strokeStyle = '#fff'; vctx.lineWidth = 1.5; vctx.beginPath(); vctx.arc(at[0], at[1], r, 0, 7); vctx.stroke();
  }
  if (current && finger) magnify();
}
// A magnified view of what is under your finger, in a top corner it isn't covering.
function magnify() {
  const d = window.devicePixelRatio || 1, zoom = 2, edge = 10 * d;
  const R = Math.min(64 * d, view.width / 4, view.height / 4);
  const [px, py] = finger;
  const busyCorner = px < 2 * R + edge + 40 * d && py < 2 * R + edge + 60 * d;
  const cx = busyCorner ? view.width - edge - R : edge + R, cy = edge + R, half = R / zoom;
  vctx.save(); vctx.setTransform(1, 0, 0, 1, 0, 0);
  vctx.beginPath(); vctx.arc(cx, cy, R, 0, 7); vctx.clip();
  // copy first: drawing the screen onto itself after painting the backdrop must not pick up the lens
  const bit = canvas(Math.ceil(2 * half), Math.ceil(2 * half));
  bit.getContext('2d').drawImage(view, px - half, py - half, 2 * half, 2 * half, 0, 0, 2 * half, 2 * half);
  vctx.fillStyle = '#0d0e11'; vctx.fillRect(cx - R, cy - R, 2 * R, 2 * R);
  vctx.drawImage(bit, 0, 0, 2 * half, 2 * half, cx - R, cy - R, 2 * R, 2 * R);
  const r = mode === 'lasso' ? 3 * d : Number($('size').value) / 2 * d * zoom;   // brush outline, or a dot for the lasso tip
  for (const [color, width] of [['#000', 3 * d], ['#fff', 1.5 * d]]) {
    vctx.strokeStyle = color; vctx.lineWidth = width; vctx.beginPath(); vctx.arc(cx, cy, r, 0, 7); vctx.stroke();
  }
  vctx.restore();
  vctx.strokeStyle = '#fff'; vctx.lineWidth = 2 * d; vctx.beginPath(); vctx.arc(cx, cy, R, 0, 7); vctx.stroke();
}

/* ---------- keeping the original's camera data (EXIF) ----------
   All on this device. We read the EXIF block from the original file and write a
   fresh one from a list of known text and number tags. Nothing else is copied, so
   old previews of the photo (thumbnail, maker notes, depth, or motion data) can't
   bring back what you erased. */
const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
const list16 = s => s.split(' ').map(h => parseInt(h, 16));
const KEEP0 = list16('010e 010f 0110 011a 011b 0128 0131 0132 013b 0213 8298 9c9b 9c9c 9c9d 9c9e 9c9f');
const KEEPX = list16('829a 829d 8822 8824 8827 8830 8831 8832 8833 8834 8835 9000 9003 9004 9010 9011 9012 9101 9102 9201 9202 9203 9204 9205 9206 9207 9208 9209 920a 9286 9290 9291 9292 a000 a001 a002 a003 a20e a20f a210 a215 a217 a300 a301 a302 a401 a402 a403 a404 a405 a406 a407 a408 a409 a40a a40b a40c a420 a430 a431 a432 a433 a434 a435 a460 a461 a462');
const KEEPG = Array.from({length: 32}, (_, i) => i);
const ascii = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n));
const be = (b, at, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[at + i]; return v; };

// The raw TIFF block inside a JPEG, HEIC, PNG, or WebP file, or null.
function findExif(b) {
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let p = 2; p + 4 <= b.length && b[p] === 0xff;) {
      const m = b[p + 1];
      if (m === 0xff) { p++; continue; }
      if (m === 0xda || m === 0xd9) break;
      const n = be(b, p + 2, 2);
      if (m === 0xe1 && ascii(b, p + 4, 6) === 'Exif\0\0') return b.subarray(p + 10, p + 2 + n);
      p += 2 + n;
    }
  } else if (ascii(b, 1, 3) === 'PNG') {
    for (let p = 8; p + 12 <= b.length; p += 12 + be(b, p, 4)) {
      if (ascii(b, p + 4, 4) === 'eXIf') return b.subarray(p + 8, p + 8 + be(b, p, 4));
    }
  } else if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    for (let p = 12; p + 8 <= b.length;) {
      const n = b[p + 4] + b[p + 5] * 256 + b[p + 6] * 65536 + b[p + 7] * 16777216;
      if (ascii(b, p, 4) === 'EXIF') { const t = b.subarray(p + 8, p + 8 + n); return ascii(t, 0, 4) === 'Exif' ? t.subarray(6) : t; }
      p += 8 + n + (n & 1);
    }
  } else if (ascii(b, 4, 4) === 'ftyp') return heicExif(b);
  return null;
}
function boxes(b, start, end) {
  const out = [];
  for (let p = start; p + 8 <= end;) {
    let n = be(b, p, 4), head = 8;
    if (n === 1) { n = be(b, p + 8, 8); head = 16; } else if (n === 0) n = end - p;
    if (n < head || p + n > end) break;
    out.push({type: ascii(b, p + 4, 4), start: p + head, end: p + n});
    p += n;
  }
  return out;
}
// HEIC keeps EXIF as an "item": find its number in iinf, then its position in iloc.
function heicExif(b) {
  const meta = boxes(b, 0, b.length).find(x => x.type === 'meta');
  if (!meta) return null;
  const kids = boxes(b, meta.start + 4, meta.end), get = t => kids.find(x => x.type === t);
  const iinf = get('iinf'), iloc = get('iloc'), idat = get('idat');
  if (!iinf || !iloc) return null;
  let id = null;
  for (const e of boxes(b, iinf.start + (b[iinf.start] ? 8 : 6), iinf.end)) {
    const v = b[e.start], w = v === 3 ? 4 : 2;
    if (e.type === 'infe' && v >= 2 && ascii(b, e.start + 6 + w, 4) === 'Exif') id = be(b, e.start + 4, w);
  }
  if (id === null) return null;
  const v = b[iloc.start];
  let p = iloc.start + 4;
  const take = n => { const x = be(b, p, n); p += n; return x; };
  const a = take(1), c = take(1);
  const offN = a >> 4, lenN = a & 15, baseN = c >> 4, indexN = v ? c & 15 : 0;
  for (let items = take(v < 2 ? 2 : 4); items > 0 && p < iloc.end; items--) {
    const item = take(v < 2 ? 2 : 4), method = v ? take(2) & 15 : 0;
    take(2);
    const base = take(baseN), parts = [];
    for (let k = take(2); k > 0; k--) { take(indexN); const off = take(offN), len = take(lenN); parts.push([base + off, len]); }
    if (item !== id || method > 1) continue;
    const root = method === 1 ? (idat ? idat.start : NaN) : 0;
    const data = new Uint8Array(parts.reduce((s, x) => s + x[1], 0));
    let at = 0;
    for (const [off, len] of parts) { data.set(b.subarray(root + off, root + off + len), at); at += len; }
    return data.subarray(4 + be(data, 0, 4));
  }
  return null;
}
// TIFF block -> the tags we keep, or null.
function parseExif(t) {
  if (!t || t.length < 8) return null;
  const le = t[0] === 0x49, v = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const u16 = p => v.getUint16(p, le), u32 = p => v.getUint32(p, le);
  if (u16(2) !== 42) return null;
  const read = off => {
    const m = new Map();
    if (!off || off + 2 > t.length) return m;
    for (let i = 0, n = u16(off); i < n; i++) {
      const e = off + 2 + 12 * i;
      if (e + 12 > t.length) break;
      const tag = u16(e), type = u16(e + 2), count = u32(e + 4), size = (TYPE_SIZE[type] || 0) * count;
      const at = size > 4 ? u32(e + 8) : e + 8;
      if (!size || size > 8192 || at + size > t.length) continue;
      m.set(tag, {tag, type, count, data: t.slice(at, at + size), value: type === 3 ? u16(at) : u32(e + 8)});
    }
    return m;
  };
  const only = (m, keep) => [...m.values()].filter(x => keep.includes(x.tag));
  const zero = read(u32(4)), sub = tag => (zero.has(tag) ? read(zero.get(tag).value) : new Map());
  let gps = only(sub(0x8825), KEEPG);
  // Android blanks the location of some picked photos. Don't write "0, 0" as if it were real.
  const blank = tag => { const x = gps.find(g => g.tag === tag); return !x || x.data.every((n, i) => (i % 8 > 3) || !n); };
  if (blank(2) && blank(4)) gps = [];
  return {le, zero: only(zero, KEEP0), exif: only(sub(0x8769), KEEPX), gps};
}
// A fresh EXIF block for a picture that is already upright and w x h pixels.
function buildExif(m, w, h) {
  const le = m.le;
  const num = (tag, type, n) => { const data = new Uint8Array(type === 3 ? 2 : 4), d = new DataView(data.buffer); type === 3 ? d.setUint16(0, n, le) : d.setUint32(0, n, le); return {tag, type, count: 1, data}; };
  const set = (list, ...add) => list.filter(x => !add.some(y => y.tag === x.tag)).concat(add).sort((a, b) => a.tag - b.tag);
  const exif = set(m.exif, num(0xa001, 3, 1), num(0xa002, 4, w), num(0xa003, 4, h));   // the canvas writes sRGB
  const zero = set(m.zero, num(0x0112, 3, 1), num(0x8769, 4, 0), ...(m.gps.length ? [num(0x8825, 4, 0)] : []));
  const gps = set(m.gps);
  const sizeOf = l => 6 + 12 * l.length + l.reduce((s, x) => s + (x.data.length > 4 ? x.data.length + (x.data.length & 1) : 0), 0);
  const exifAt = 8 + sizeOf(zero), gpsAt = exifAt + sizeOf(exif), total = gpsAt + (gps.length ? sizeOf(gps) : 0);
  if (total > 65000) return null;
  const out = new Uint8Array(total), v = new DataView(out.buffer);
  out.set(le ? [0x49, 0x49] : [0x4d, 0x4d]); v.setUint16(2, 42, le); v.setUint32(4, 8, le);
  const write = (l, off) => {
    v.setUint16(off, l.length, le);
    let extra = off + 6 + 12 * l.length;
    l.forEach((x, i) => {
      const e = off + 2 + 12 * i;
      v.setUint16(e, x.tag, le); v.setUint16(e + 2, x.type, le); v.setUint32(e + 4, x.count, le);
      if (x.data.length > 4) { v.setUint32(e + 8, extra, le); out.set(x.data, extra); extra += x.data.length + (x.data.length & 1); }
      else out.set(x.data, e + 8);
    });
  };
  zero.find(x => x.tag === 0x8769).data = num(0, 4, exifAt).data;
  if (gps.length) zero.find(x => x.tag === 0x8825).data = num(0, 4, gpsAt).data;
  write(zero, 8); write(exif, exifAt); if (gps.length) write(gps, gpsAt);
  return out;
}
// Put the block into a JPEG made by the canvas (which has no EXIF of its own).
async function withExif(jpeg, m, w, h) {
  const tiff = m && buildExif(m, w, h);
  if (!tiff) return jpeg;
  const b = new Uint8Array(await jpeg.arrayBuffer());
  const skip = b[2] === 0xff && b[3] === 0xe0 ? 4 + be(b, 4, 2) : 2;   // drop the plain JFIF header
  const n = tiff.length + 8;
  const head = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, n >> 8, n & 255, 0x45, 0x78, 0x69, 0x66, 0, 0]);
  return new Blob([head, tiff, b.subarray(skip)], {type: 'image/jpeg'});
}

/* ---------- opening a photo ---------- */
function viaImg(blob) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(blob), im = new Image();
    im.onload = () => { URL.revokeObjectURL(url); res(im); };
    im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('decode')); };
    im.src = url;
  });
}
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}
async function decode(file) {
  try { return await viaImg(file); } catch (e) {
    if (!/\.hei[cf]$/i.test(file.name) && !/hei[cf]/i.test(file.type)) throw e;
    status('Converting HEIC photo on this device…');
    if (!window.heic2any) await loadScript('?a=heic');
    const jpg = await window.heic2any({blob: file, toType: 'image/jpeg', quality: 0.95});
    return viaImg(Array.isArray(jpg) ? jpg[0] : jpg);
  }
}
async function open(file) {
  if (!file || busy) return;
  status('Opening…');
  try {
    const im = await decode(file);            // the browser applies the photo's rotation
    let info = null;
    try { info = parseExif(findExif(new Uint8Array(await file.arrayBuffer()))); } catch (_) {}
    let w = im.naturalWidth, h = im.naturalHeight, note = '';
    if (w * h > MAX_PIXELS) {
      const k = Math.sqrt(MAX_PIXELS / (w * h)); w = Math.round(w * k); h = Math.round(h * k);
      note = `Very large photo, working at ${w} × ${h}.`;
    }
    work = canvas(w, h); wctx = ctx2(work);
    wctx.fillStyle = '#fff'; wctx.fillRect(0, 0, w, h); wctx.drawImage(im, 0, 0, w, h);
    original = canvas(w, h); ctx2(original).drawImage(work, 0, 0);
    fileName = file.name.replace(/\.[^.]+$/, '') || 'photo';
    metadata = info;
    $('refiles').hidden = !(android && !(info && info.gps.length));
    fade($('refiles'), 6000);
    strokes = []; history = []; current = null; savedEdit = 0;
    setMode('brush');
    $('empty').hidden = true; $('tools').hidden = false;
    status(note || 'Paint over what you want gone');
    resize(); buttons();
  } catch (e) {
    status('That file could not be opened. Try a JPEG, PNG, or HEIC photo.');
  }
}

/* ---------- painting ---------- */
const HINT = {brush: 'Paint over what you want gone', lasso: 'Draw a loop around what you want gone', unselect: 'Brush over the red to unselect it'};
let strokeId = 0;
function setMode(m) {
  mode = m; current = null;
  $('mode-' + m).checked = true;
  $('size').disabled = m === 'lasso';
}
const pos = e => { const r = view.getBoundingClientRect(), d = view.width / r.width; return [(e.clientX - r.left) * d, (e.clientY - r.top) * d]; };
const toImage = p => [(p[0] - tx) / scale, (p[1] - ty) / scale];
function startPinch() {
  const [a, b] = [...pointers.values()];
  pinch = {d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]};
}
let pan = null;
view.addEventListener('pointerdown', e => {
  if (!work) return;
  e.preventDefault();
  try { view.setPointerCapture(e.pointerId); } catch (_) {}
  const p = pos(e); pointers.set(e.pointerId, p);
  if (pointers.size === 2) { current = null; hover = null; startPinch(); draw(); return; }
  if (pointers.size > 2) return;
  if (e.button === 1 || e.button === 2) { pan = p; return; }
  if (busy || comparing) return;
  $('refiles').hidden = true;
  const r = Number($('size').value) / 2 * (window.devicePixelRatio || 1) / scale;
  current = {id: ++strokeId, type: mode, r: mode === 'lasso' ? 0 : r, size: r, pts: [toImage(p)]};
  finger = e.pointerType === 'mouse' ? null : p; status(''); draw();
});
view.addEventListener('pointermove', e => {
  if (!work) return;
  const p = pos(e);
  hover = e.pointerType === 'mouse' ? p : null;
  if (!pointers.has(e.pointerId)) { if (hover) draw(); return; }
  pointers.set(e.pointerId, p);
  if (pointers.size >= 2 && pinch) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    tx += m[0] - pinch.m[0]; ty += m[1] - pinch.m[1]; zoomAt(m[0], m[1], d / pinch.d);
    pinch = {d, m};
  } else if (pan) { tx += p[0] - pan[0]; ty += p[1] - pan[1]; pan = p; }
  else if (current) { current.pts.push(toImage(p)); if (finger) finger = p; }
  draw();
});
function end(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (pointers.size < 2) pinch = null;
  pan = null;
  if (current && e.type !== 'pointercancel') {
    // keep only strokes that touch the picture
    const s = current;
    let hit = s.pts.some(([x, y]) => x > -s.r && y > -s.r && x < work.width + s.r && y < work.height + s.r);
    if (s.type === 'lasso') {   // a tap or a straight line encloses nothing
      const b = bounds(s);
      hit = s.pts.length > 2 && (b.x1 - b.x0) * scale > 8 && (b.y1 - b.y0) * scale > 8;
    }
    if (s.type === 'unselect') hit = hit && selected();   // nothing to take away from
    if (hit) strokes.push(s);
  }
  current = null; draw(); buttons();
}
view.addEventListener('pointerup', end);
view.addEventListener('pointercancel', end);
view.addEventListener('pointerleave', () => { hover = null; draw(); });
view.addEventListener('contextmenu', e => e.preventDefault());
view.addEventListener('wheel', e => { if (!work) return; e.preventDefault(); const p = pos(e); zoomAt(p[0], p[1], Math.exp(-e.deltaY * 0.0015)); draw(); }, {passive: false});

/* ---------- erasing ---------- */
const bounds = s => {
  if (s.type === 'snap') return {...s.box, strokes: [s]};
  const xs = s.pts.map(p => p[0]), ys = s.pts.map(p => p[1]);
  return {x0: Math.max(0, Math.min(...xs) - s.r), y0: Math.max(0, Math.min(...ys) - s.r),
          x1: Math.min(work.width, Math.max(...xs) + s.r), y1: Math.min(work.height, Math.max(...ys) + s.r), strokes: [s]};
};
const union = (a, b) => ({x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), strokes: a.strokes.concat(b.strokes)});
// Paint far apart is handled separately, so each spot keeps as much detail as possible.
function groups() {
  let g = survivors();
  const reach = b => Math.max(96, Math.max(b.x1 - b.x0, b.y1 - b.y0) * 0.4);
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < g.length && !again; i++) for (let j = i + 1; j < g.length && !again; j++) {
      const a = g[i], b = g[j], m = Math.max(reach(a), reach(b));
      if (a.x0 - m < b.x1 && b.x0 - m < a.x1 && a.y0 - m < b.y1 && b.y0 - m < a.y1) { g[i] = union(a, b); g.splice(j, 1); again = true; }
    }
    if (!again && g.length > 4) { g[0] = union(g[0], g.pop()); again = true; }
  }
  return g;
}
function cropFor(b) {
  const side = Math.max(512, Math.max(b.x1 - b.x0, b.y1 - b.y0) * 2);
  const w = Math.round(Math.min(side, work.width)), h = Math.round(Math.min(side, work.height));
  const x = Math.round(Math.min(Math.max((b.x0 + b.x1) / 2 - w / 2, 0), work.width - w));
  const y = Math.round(Math.min(Math.max((b.y0 + b.y1) / 2 - h / 2, 0), work.height - h));
  return {x, y, w, h};
}
// 512x512 mask of the selection, grown by `grow` pixels, as values 0..1. `only` limits which
// adding strokes count; unselect strokes always apply, in the order they were drawn.
function maskOf(only, c, grow) {
  const m = canvas(512, 512), x = ctx2(m), sx = 512 / c.w, sy = 512 / c.h;
  x.fillStyle = '#000'; x.fillRect(0, 0, 512, 512);
  x.setTransform(sx, 0, 0, sy, -c.x * sx, -c.y * sy);
  for (const s of strokes) {
    if (s.type === 'snap') { applySnap(x, s, only.includes(s), only.includes(s) ? tint(s.keep, '#fff') : null); continue; }
    const off = s.type === 'unselect';
    if (!off && !only.includes(s)) continue;
    x.strokeStyle = x.fillStyle = off ? '#000' : '#fff';
    paintStroke(x, s, off ? 1 / Math.min(sx, sy) : 0);
  }
  const d = x.getImageData(0, 0, 512, 512).data, v = new Float32Array(512 * 512);
  // Grow the finished selection, not each stroke, so erasing all the red leaves no margin behind.
  const reach = Math.floor(grow), disc = [];
  for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) if (dx * dx + dy * dy <= grow * grow) disc.push([dx, dy]);
  const on = (px, py) => d[(py * 512 + px) * 4] > 40;
  for (let py = 0; py < 512; py++) for (let px = 0; px < 512; px++) {
    if (!on(px, py)) continue;
    v[py * 512 + px] = 1;
    if (px && py && px < 511 && py < 511 && on(px - 1, py) && on(px + 1, py) && on(px, py - 1) && on(px, py + 1)) continue;   // only edges need growing
    for (const [dx, dy] of disc) {
      const qx = px + dx, qy = py + dy;
      if (qx >= 0 && qy >= 0 && qx < 512 && qy < 512) v[qy * 512 + qx] = 1;
    }
  }
  return v;
}
function blur(v, r) {
  const n = 512, t = new Float32Array(n * n), o = new Float32Array(n * n);
  const pass = (src, dst, step, line) => {
    for (let a = 0; a < n; a++) {
      const base = a * line; let sum = 0;
      for (let k = -r; k <= r; k++) sum += src[base + Math.min(n - 1, Math.max(0, k)) * step];
      for (let b = 0; b < n; b++) {
        dst[base + b * step] = sum / (2 * r + 1);
        sum += src[base + Math.min(n - 1, b + r + 1) * step] - src[base + Math.max(0, b - r) * step];
      }
    }
  };
  pass(v, t, 1, n); pass(t, o, n, 1);
  return o;
}
const grey = v => {
  const m = canvas(512, 512), x = ctx2(m), d = x.createImageData(512, 512);
  for (let i = 0; i < v.length; i++) { d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = v[i] * 255; d.data[i * 4 + 3] = 255; }
  x.putImageData(d, 0, 0); return m;
};
const b64 = c => c.toDataURL('image/png').split(',')[1];

/* A phone may freeze this tab or drop its connection mid-edit. Each edit has an ID, the server
   keeps the finished result for a while, and we ask for it instead of trusting one connection. */
let wake = null;
const nudge = () => { if (wake) wake(); };
document.addEventListener('visibilitychange', () => { if (!document.hidden) nudge(); });
for (const ev of ['focus', 'online', 'pageshow']) addEventListener(ev, nudge);
const pause = ms => new Promise(res => { const done = () => { clearTimeout(t); wake = null; res(); }, t = setTimeout(done, ms); wake = done; });
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
const SIGNED_OUT = 'You were signed out. Reload the page and sign in.';
const timeLimit = ms => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; };

async function ask(id) {
  try {
    const r = await fetch('?a=job&j=' + id, {credentials: 'same-origin', cache: 'no-store', signal: timeLimit(20000)});
    if (r.status === 401) return {state: 'signedout'};
    if (!r.ok) return null;
    return r.headers.get('Content-Type') === 'image/png' ? {blob: await r.blob()} : await r.json();
  } catch (e) { return null; }
}

// One upload, watched until there is a result. Returns the picture, or null if the server does
// not have the job, or the server's words if it ran short (worth another go).
async function watch(id, url, payload, say) {
  const ctl = new AbortController(), started = Date.now();
  let post = null, seen = false, misses = 0, unreachable = 0, waits = 0, wait = 12000;
  (async () => {
    try {
      const r = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Erase': '1'}, body: payload, credentials: 'same-origin', signal: ctl.signal});
      if (r.ok && r.headers.get('Content-Type') === 'image/png') post = {blob: await r.blob()};
      else if (r.status === 401) post = {fatal: SIGNED_OUT};
      else if ([400, 413, 429].includes(r.status)) post = {fatal: (await r.json().catch(() => ({}))).error || 'The server refused that edit.'};
      else post = {};
    } catch (e) { post = {}; }
    nudge();
  })();
  try {
    for (;;) {
      if (post && !seen) seen = true; else await pause(wait);
      if (post) seen = true;
      if (post && post.blob) return post.blob;
      if (post && post.fatal) throw new Error(post.fatal);
      wait = 4000;
      const s = await ask(id);
      if (post && post.blob) return post.blob;
      if (!s) {
        say('no connection yet');
        if (++unreachable >= 20) throw new Error('No server connection. Tap Erase to try again.');
        continue;
      }
      unreachable = 0;
      if (s.blob) return s.blob;
      if (s.state === 'signedout') throw new Error(SIGNED_OUT);
      if (s.state === 'failed') { if (s.code === 503) return s.error; throw new Error(s.error); }
      if (s.state === 'running') {
        misses = 0; say('server still working');
        if (++waits >= 60) throw new Error('Server too slow. Tap Erase to try again.');
      } else {
        say('');
        if (!post && s.state === 'unknown' && Date.now() - started < 45000) continue;   // still uploading
        if (++misses >= 2) return null;
      }
    }
  } finally { ctl.abort(); }
}

async function send(payload, quick, say) {
  const id = newId(), url = '?a=erase&j=' + id + (quick ? '&m=quick' : ''), t0 = Date.now();
  for (let attempt = 1; ; attempt++) {
    const got = await watch(id, url, payload, say);
    if (got && typeof got !== 'string') {
      fetch('?a=done&j=' + id, {method: 'POST', headers: {'X-Erase': '1'}, credentials: 'same-origin', keepalive: true}).catch(() => {});
      return got;
    }
    // Re-send by itself only while you are still likely to be waiting for it.
    if (attempt >= 3 || Date.now() - t0 > 60000) {
      const e = new Error(got || 'That edit was lost. Tap Erase to run it again.');
      e.keep = true; throw e;
    }
    await pause(2000);
  }
}

async function erase(quick) {
  if (busy || !strokes.length) return;
  busy = true; hover = null; buttons();
  const list = groups(), undo = [];
  const t0 = Date.now(); let label = '', note = '';
  const each = (quick ? 'a few seconds' : '~10s') + (list.length > 1 ? ' each' : '');
  const tick = setInterval(() => status(`${label} · ${Math.round((Date.now() - t0) / 1000)}s (${note || each})`, true), 500);
  try {
    for (let n = 0; n < list.length; n++) {
      label = list.length > 1 ? `Erasing spot ${n + 1} of ${list.length}` : 'Erasing 1 spot';
      note = ''; status(label, true);
      const c = cropFor(list[n]);
      const patch = canvas(512, 512), px = ctx2(patch);
      px.drawImage(work, c.x, c.y, c.w, c.h, 0, 0, 512, 512);
      const blob = await send(JSON.stringify({image: b64(patch), mask: b64(grey(maskOf(strokes, c, 6)))}), quick, t => { note = t; });
      const result = await viaImg(blob);
      const rc = canvas(512, 512), rx = ctx2(rc);
      rx.drawImage(result, 0, 0);
      // Soft edge: fully replaced where you painted, fading out over a few pixels.
      const inside = maskOf(list[n].strokes, c, 0.5), soft = blur(blur(maskOf(list[n].strokes, c, 3), 3), 2);
      const d = rx.getImageData(0, 0, 512, 512);
      for (let i = 0; i < soft.length; i++) d.data[i * 4 + 3] = Math.round(255 * Math.max(inside[i], soft[i]));
      rx.putImageData(d, 0, 0);
      const keep = canvas(c.w, c.h); ctx2(keep).drawImage(work, c.x, c.y, c.w, c.h, 0, 0, c.w, c.h);
      undo.push({x: c.x, y: c.y, img: keep});
      wctx.drawImage(rc, 0, 0, 512, 512, c.x, c.y, c.w, c.h);
      draw();
    }
    history.push({id: ++edits, patches: undo, strokes: strokes.slice()});
    if (history.length > 6) history.shift();
    strokes = [];
    status(quick ? 'Done. Looks off? Undo, then use Erase.' : 'Done. Paint again to touch up, or Save.');
  } catch (e) {
    restore(undo);
    status(e.message, e.keep);
  } finally {
    clearInterval(tick); busy = false; draw(); buttons();
  }
}
function restore(patches) {
  for (let i = patches.length - 1; i >= 0; i--) wctx.drawImage(patches[i].img, patches[i].x, patches[i].y);
}

async function jpeg() {
  const blob = await new Promise(res => work.toBlob(res, 'image/jpeg', 0.95));
  try { return await withExif(blob, metadata, work.width, work.height); } catch (_) { return blob; }
}
// Keep the source name and effect, but give each download its own UTC time and page token.
// The time advances even if two saves happen in one millisecond or the clock goes back.
const downloadPageToken = Array.from(crypto.getRandomValues(new Uint8Array(4)),
  byte => byte.toString(16).padStart(2, '0')).join('');
let lastDownloadMillis = 0;
function downloadName(name) {
  lastDownloadMillis = Math.max(Date.now(), lastDownloadMillis + 1);
  const stamp = new Date(lastDownloadMillis).toISOString().replace(/[-:.]/g, '');
  const dot = name.lastIndexOf('.');
  return `${name.slice(0, dot)}-${stamp}-${downloadPageToken}${name.slice(dot)}`;
}

async function save() {
  const before = savedEdit;
  savedEdit = version(); buttons();   // grey out at once, until the picture changes again
  try {
    const a = document.createElement('a'); a.href = URL.createObjectURL(await jpeg()); a.download = downloadName(fileName + '-erased.jpg');
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    status('Saved to your downloads');
  } catch (e) {
    savedEdit = before; buttons(); status('Saving failed, try again.');
  }
}
async function share() {
  const f = new File([await jpeg()], fileName + '-erased.jpg', {type: 'image/jpeg'});
  try { await navigator.share({files: [f]}); } catch (e) { if (e.name !== 'AbortError') status('Sharing failed, use Save.'); }
}

$('file').addEventListener('change', e => { open(e.target.files[0]); e.target.value = ''; });
$('files').addEventListener('change', e => { open(e.target.files[0]); e.target.value = ''; });
if (android) $('viafiles').hidden = false;
$('erase').addEventListener('click', () => erase(false));
$('quick').addEventListener('click', () => erase(true));
$('undo').addEventListener('click', () => {
  if (strokes.length) strokes.pop();
  else if (history.length) { const h = history.pop(); restore(h.patches); strokes = h.strokes; }
  status(''); draw(); buttons();
});
$('fit').addEventListener('click', fit);
$('snap').addEventListener('click', recalculate);

/* ---------- reset: back to the start screen ---------- */
$('reset').addEventListener('click', () => {
  if (busy || !work) return;
  if (history.length && version() !== savedEdit && !confirm('Discard the unsaved erases and start over?')) return;
  work = wctx = original = metadata = current = pinch = pan = hover = null;
  strokes = []; history = []; savedEdit = 0; comparing = false; fileName = 'photo';
  pointers.clear(); setMode('brush');
  $('empty').hidden = false; $('tools').hidden = true; $('refiles').hidden = true;
  status(''); draw(); buttons();
});

/* ---------- hold "?" to see what the buttons are ---------- */
function names(on) {
  document.querySelectorAll('.tipname').forEach(t => t.remove());
  if (!on) return;
  for (const el of document.querySelectorAll('[data-label]')) {
    const r = el.getBoundingClientRect();
    if (!r.width) continue;   // not on screen
    if (el.htmlFor && $(el.htmlFor).checked) continue;   // the active mode already shows its name
    const t = document.createElement('div'); t.className = 'tipname'; t.textContent = el.dataset.label; document.body.appendChild(t);
    const w = t.offsetWidth, below = el.closest('header');
    t.style.left = Math.min(Math.max(r.left + r.width / 2 - w / 2, 4), innerWidth - w - 4) + 'px';
    t.style.top = (below ? r.bottom + 4 : r.top - t.offsetHeight + 4) + 'px';
  }
}
$('help').addEventListener('pointerdown', () => names(true));
$('help').addEventListener('touchstart', e => e.preventDefault(), {passive: false});
for (const ev of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) $('help').addEventListener(ev, () => names(false));
$('help').addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') names(true); });
$('help').addEventListener('keyup', () => names(false));
$('help').addEventListener('contextmenu', e => e.preventDefault());
for (const m of ['brush', 'lasso', 'unselect']) $('mode-' + m).addEventListener('change', () => { setMode(m); status(HINT[m]); draw(); });
$('size').addEventListener('input', () => { hover = [view.width / 2, view.height / 2]; draw(); });
$('size').addEventListener('change', () => { hover = null; draw(); });
// Remember the brush size on this device. Storage can be blocked, so never depend on it.
try { const v = Number(localStorage.getItem('erase-size')); if (v) $('size').value = v; } catch (_) {}
$('size').addEventListener('input', () => { try { localStorage.setItem('erase-size', $('size').value); } catch (_) {} });
const cmp = on => { if (!history.length) return; comparing = on; draw(); };
$('compare').addEventListener('pointerdown', () => cmp(true));
// Stops Android treating a long press as text selection, which would cancel the hold.
$('compare').addEventListener('touchstart', e => e.preventDefault(), {passive: false});
for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) $('compare').addEventListener(ev, () => cmp(false));
$('compare').addEventListener('contextmenu', e => e.preventDefault());
$('save').addEventListener('click', save);
$('share').addEventListener('click', share);
if (navigator.canShare && navigator.canShare({files: [new File([''], 'a.jpg', {type: 'image/jpeg'})]}) && matchMedia('(pointer:coarse)').matches) $('share').hidden = false;
stage.addEventListener('dragover', e => e.preventDefault());
stage.addEventListener('drop', e => { e.preventDefault(); open(e.dataTransfer.files[0]); });
new ResizeObserver(resize).observe(stage);
buttons();

/* ---------- installed app: photos shared from other apps ----------
   The service worker keeps a shared photo on this device; we pick it up here.
   It never goes to the server. */
async function takeShared() {
  if (!window.caches) return;
  const c = await caches.open('shared'), r = await c.match('shared-photo');
  if (!r) return;
  await c.delete('shared-photo');
  if (Date.now() - Number(r.headers.get('X-At')) > 15 * 60000) return;   // stale, e.g. left behind at the sign-in page
  open(new File([await r.blob()], decodeURIComponent(r.headers.get('X-Name')), {type: r.headers.get('Content-Type')}));
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('?a=sw').catch(() => {});
takeShared().catch(() => status('The shared photo could not be opened. Use Choose a photo.'));
})();
