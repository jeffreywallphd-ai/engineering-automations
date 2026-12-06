// Engineering drawing comparison: pages are rendered, registered (scale and offset fitted from the
// drawing border, then refined on the line work), and compared with a line-tolerant ink difference.
// Used by wiring.js when analysis.opts.drawing is set.
const DRAWING_MAX_PIXELS = 2400;
const DRAWING_FINGERPRINT_PIXELS = 640;
const DRAWING_GRID = [40, 28];
const DRAWING_TILE = 16;
const DRAWING_TILE_MIN = 6;
const DRAWING_REGION_MIN = 24;
const DRAWING_SAMPLES = 40000;
const DRAWING_TEXT_MIN = 20;
const DRAWING_BLOCK = 240;
const DRAWING_LOCAL_RANGE = 0.1;

// Dark or colored pixels count as ink. Saturated red (e.g. a "SUPERSEDED" stamp) is skipped when ignoreRed is set.
function drawingInk(pixels, width, height, ignoreRed) {
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    const r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
    if (Math.min(r, g, b) >= 190) continue;
    if (ignoreRed && r > 140 && r - Math.max(g, b) > 60) continue;
    mask[i] = 1;
  }
  return mask;
}

function drawingDilate(mask, width, height, radius) {
  if (radius <= 0) return mask;
  const tmp = new Uint8Array(mask.length), out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let count = 0;
    for (let x = 0; x < Math.min(radius, width); x++) count += mask[row + x];
    for (let x = 0; x < width; x++) {
      if (x + radius < width) count += mask[row + x + radius];
      if (x - radius - 1 >= 0) count -= mask[row + x - radius - 1];
      tmp[row + x] = count > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < width; x++) {
    let count = 0;
    for (let y = 0; y < Math.min(radius, height); y++) count += tmp[y * width + x];
    for (let y = 0; y < height; y++) {
      if (y + radius < height) count += tmp[(y + radius) * width + x];
      if (y - radius - 1 >= 0) count -= tmp[(y - radius - 1) * width + x];
      out[y * width + x] = count > 0 ? 1 : 0;
    }
  }
  return out;
}

// Outer drawing border: the outermost long straight lines; falls back to the ink extent.
function drawingFrame(mask, width, height) {
  const cols = new Uint32Array(width), rows = new Uint32Array(height);
  let total = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) if (mask[row + x]) { cols[x]++; rows[y]++; total++; }
  }
  const extent = (counts, length) => {
    const trim = total * 0.001;
    let lo = 0, hi = length - 1, acc = 0;
    while (lo < length - 1 && acc + counts[lo] <= trim) acc += counts[lo++];
    acc = 0;
    while (hi > 0 && acc + counts[hi] <= trim) acc += counts[hi--];
    return [lo, hi];
  };
  const lines = (counts, length, span) => {
    const found = [];
    for (let i = 0; i < length; i++) if (counts[i] > span * 0.4) found.push(i);
    return found.length >= 2 && found[found.length - 1] - found[0] > length * 0.5 ? [found[0], found[found.length - 1]] : null;
  };
  const bx = extent(cols, width), by = extent(rows, height);
  const lx = lines(cols, width, height), ly = lines(rows, height, width);
  return {
    border: lx && ly ? { l: lx[0], r: lx[1], t: ly[0], b: ly[1] } : null,
    extent: { l: bx[0], r: bx[1], t: by[0], b: by[1] },
    ink: total
  };
}

function drawingSamples(mask, width, height, limit) {
  let total = 0;
  for (let i = 0; i < mask.length; i++) total += mask[i];
  const stride = Math.max(1, Math.floor(total / limit));
  const xs = [], ys = [];
  let seen = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    if (seen++ % stride === 0) { xs.push(i % width); ys.push(Math.floor(i / width)); }
  }
  return { xs: Float64Array.from(xs), ys: Float64Array.from(ys) };
}

function drawingHits(samples, map, mask, width, height) {
  const [sx, ox, sy, oy] = map;
  let hits = 0;
  for (let k = 0; k < samples.xs.length; k++) {
    const x = Math.round(samples.xs[k] * sx + ox), y = Math.round(samples.ys[k] * sy + oy);
    if (x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x]) hits++;
  }
  return samples.xs.length ? hits / samples.xs.length : 0;
}

// map = [sx, ox, sy, oy] takes compared-page pixels to reference pixels: X = sx*x + ox, Y = sy*y + oy.
function drawingScore(map, A, B, dilA, dilB) {
  const inverse = [1 / map[0], -map[1] / map[0], 1 / map[2], -map[3] / map[2]];
  return (drawingHits(B.samples, map, dilA, A.width, A.height) + drawingHits(A.samples, inverse, dilB, B.width, B.height)) / 2;
}

function drawingRefine(map, A, B, dilA, dilB, offsetStep, scaleStep, minOffset) {
  let best = drawingScore(map, A, B, dilA, dilB);
  let steps = [scaleStep, offsetStep, scaleStep, offsetStep];
  for (let guard = 0; guard < 400 && steps[1] >= minOffset; guard++) {
    let improved = false;
    for (let k = 0; k < 4; k++) {
      for (const sign of [1, -1]) {
        const trial = map.slice();
        trial[k] += sign * steps[k];
        if (k === 0 || k === 2) {
          // Scale about the page centre so scale and offset steps stay independent.
          const centre = k === 0 ? B.width / 2 : B.height / 2;
          trial[k + 1] -= sign * steps[k] * centre;
        }
        const score = drawingScore(trial, A, B, dilA, dilB);
        if (score > best + 1e-6) { best = score; map = trial; improved = true; break; }
      }
    }
    if (!improved) steps = steps.map((s) => s / 2);
  }
  return { map, score: best };
}

function drawingMapFromBoxes(a, b) {
  const sx = (a.r - a.l) / Math.max(1, b.r - b.l), sy = (a.b - a.t) / Math.max(1, b.b - b.t);
  return [sx, a.l - sx * b.l, sy, a.t - sy * b.t];
}

// Finds the transform that best overlays page B onto page A.
function drawingRegister(A, B) {
  const coarseA = drawingDilate(A.mask, A.width, A.height, 6), coarseB = drawingDilate(B.mask, B.width, B.height, 6);
  const fineA = drawingDilate(A.mask, A.width, A.height, 1), fineB = drawingDilate(B.mask, B.width, B.height, 1);
  const starts = [];
  if (A.frame.border && B.frame.border) starts.push({ map: drawingMapFromBoxes(A.frame.border, B.frame.border), from: 'drawing border' });
  starts.push({ map: drawingMapFromBoxes(A.frame.extent, B.frame.extent), from: 'drawing extent' });
  const s = Math.min(A.width / B.width, A.height / B.height);
  starts.push({ map: [s, (A.width - s * B.width) / 2, s, (A.height - s * B.height) / 2], from: 'page fit' });
  let best = null;
  for (const start of starts) {
    if (!(start.map[0] > 0.2 && start.map[0] < 5 && start.map[2] > 0.2 && start.map[2] < 5)) continue;
    const coarse = drawingRefine(start.map, A, B, coarseA, coarseB, 16, 0.01, 2);
    const fine = drawingRefine(coarse.map, A, B, fineA, fineB, 2, 0.001, 0.25);
    if (!best || fine.score > best.score) best = { ...fine, from: start.from };
  }
  return best;
}

async function drawingRender(doc, sheet, maxPixels, ignoreRed) {
  const longest = Math.max(sheet.width, sheet.height);
  const width = Math.max(1, Math.round(sheet.width * maxPixels / longest));
  const height = Math.max(1, Math.round(sheet.height * maxPixels / longest));
  const rendered = await renderWiringPage(doc, sheet, width, height);
  const mask = drawingInk(rendered.pixels, width, height, ignoreRed);
  return { width, height, mask, viewport: rendered.viewport, frame: drawingFrame(mask, width, height) };
}

// Visual fingerprint used to pair pages without (or with different) text: ink density in a grid over the drawing extent.
async function drawingFingerprint(doc, sheet, ignoreRed) {
  const page = await drawingRender(doc, sheet, DRAWING_FINGERPRINT_PIXELS, ignoreRed);
  const box = page.frame.border || page.frame.extent;
  const [gx, gy] = DRAWING_GRID;
  const cells = new Float64Array(gx * gy), area = new Float64Array(gx * gy);
  const w = Math.max(1, box.r - box.l + 1), h = Math.max(1, box.b - box.t + 1);
  for (let y = box.t; y <= box.b; y++) {
    const cy = Math.min(gy - 1, Math.floor((y - box.t) / h * gy));
    for (let x = box.l; x <= box.r; x++) {
      const c = cy * gx + Math.min(gx - 1, Math.floor((x - box.l) / w * gx));
      area[c]++;
      cells[c] += page.mask[y * page.width + x];
    }
  }
  const bag = new Map();
  cells.forEach((ink, c) => {
    const density = area[c] ? ink / area[c] : 0;
    if (density > 0.004) bag.set(`\u0000v:${c}`, 1 + Math.round(Math.sqrt(density) * 20));
  });
  return bag;
}

function drawingWarp(B, map, width, height) {
  const warped = new Uint8Array(width * height);
  const xs = new Int32Array(width);
  for (let X = 0; X < width; X++) xs[X] = Math.round((X - map[1]) / map[0]);
  for (let Y = 0; Y < height; Y++) {
    const y = Math.round((Y - map[3]) / map[2]);
    if (y < 0 || y >= B.height) continue;
    const row = y * B.width, out = Y * width;
    for (let X = 0; X < width; X++) {
      const x = xs[X];
      if (x >= 0 && x < B.width) warped[out + X] = B.mask[row + x];
    }
  }
  return warped;
}

function drawingDownsample(mask, width, height, f) {
  const w = Math.ceil(width / f), h = Math.ceil(height / f), out = new Uint8Array(w * h);
  for (let y = 0; y < height; y++) {
    const row = y * width, orow = Math.floor(y / f) * w;
    for (let x = 0; x < width; x++) if (mask[row + x]) out[orow + Math.floor(x / f)] = 1;
  }
  return { mask: out, width: w, height: h };
}

// Views on a drawing are often moved between revisions. Each block of the reference looks for the shift
// (relative to the global alignment) that best overlays the compared page; a shift is kept only when it
// clearly beats no shift. Returns per-block shifts in reference pixels.
function drawingLocalShifts(A, warped, opts) {
  const { width, height } = A;
  const f = 4, block = DRAWING_BLOCK;
  const bx = Math.ceil(width / block), by = Math.ceil(height / block);
  const shifts = new Int16Array(bx * by * 2);
  let moved = 0;
  if (!opts.localAlign) return { shifts, bx, by, block, moved };
  const lowA = drawingDownsample(A.mask, width, height, f);
  const lowW = drawingDownsample(warped, width, height, f);
  const dilLow = drawingDilate(lowW.mask, lowW.width, lowW.height, 1);
  const fineW = drawingDilate(warped, width, height, 1);
  const R = Math.round(Math.max(width, height) * DRAWING_LOCAL_RANGE / f);
  const lb = block / f;
  for (let b = 0; b < bx * by; b++) {
    const x0 = (b % bx) * lb, y0 = Math.floor(b / bx) * lb;
    const pts = [];
    for (let y = y0; y < Math.min(lowA.height, y0 + lb); y++) for (let x = x0; x < Math.min(lowA.width, x0 + lb); x++) {
      if (lowA.mask[y * lowA.width + x]) pts.push(x, y);
    }
    if (pts.length < 60) continue;
    const stride = Math.max(1, Math.floor(pts.length / 2 / 400)) * 2;
    const score = (dx, dy) => {
      let hits = 0, n = 0;
      for (let k = 0; k < pts.length; k += stride) {
        const x = pts[k] + dx, y = pts[k + 1] + dy;
        n++;
        if (x >= 0 && y >= 0 && x < lowW.width && y < lowW.height && dilLow[y * lowW.width + x]) hits++;
      }
      return hits / n;
    };
    const base = score(0, 0);
    if (base > 0.9) continue;
    let best = { s: -1, dx: 0, dy: 0 };
    for (let dy = -R; dy <= R; dy += 2) for (let dx = -R; dx <= R; dx += 2) {
      const s = score(dx, dy) - 0.0004 * Math.hypot(dx, dy);
      if (s > best.s) best = { s, dx, dy };
    }
    for (let dy = best.dy - 1; dy <= best.dy + 1; dy++) for (let dx = best.dx - 1; dx <= best.dx + 1; dx++) {
      const s = score(dx, dy) - 0.0004 * Math.hypot(dx, dy);
      if (s > best.s) best = { s, dx, dy };
    }
    if (best.s < 0.5 || best.s - base < 0.15) continue;
    // Refine at full resolution.
    const fx0 = x0 * f, fy0 = y0 * f, full = [];
    for (let y = fy0; y < Math.min(height, fy0 + block); y++) for (let x = fx0; x < Math.min(width, fx0 + block); x++) {
      if (A.mask[y * width + x]) full.push(x, y);
    }
    const fstride = Math.max(1, Math.floor(full.length / 2 / 1500)) * 2;
    let fine = { s: -1, dx: best.dx * f, dy: best.dy * f };
    for (let dy = best.dy * f - f; dy <= best.dy * f + f; dy++) for (let dx = best.dx * f - f; dx <= best.dx * f + f; dx++) {
      let hits = 0, n = 0;
      for (let k = 0; k < full.length; k += fstride) {
        const x = full[k] + dx, y = full[k + 1] + dy;
        n++;
        if (x >= 0 && y >= 0 && x < width && y < height && fineW[y * width + x]) hits++;
      }
      if (hits / n > fine.s) fine = { s: hits / n, dx, dy };
    }
    shifts[b * 2] = fine.dx;
    shifts[b * 2 + 1] = fine.dy;
    moved++;
  }
  return { shifts, bx, by, block, moved };
}

// Differences in the reference pixel grid. Ink with no counterpart within `tolerance` pixels counts as changed.
// A pixel is matched under its own block's shift or a neighbouring block's shift, so views straddling blocks still match.
function drawingDifferences(A, B, map, opts) {
  const { width, height } = A;
  const warped = drawingWarp(B, map, width, height);
  const local = drawingLocalShifts(A, warped, opts);
  const { shifts, bx, by, block } = local;
  const hyp = [];
  for (let b = 0; b < bx * by; b++) {
    const cx = b % bx, cy = Math.floor(b / bx);
    const list = [shifts[b * 2], shifts[b * 2 + 1]];
    const seen = new Set([`${list[0]},${list[1]}`]);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= bx || ny >= by) continue;
      const n = ny * bx + nx, key = `${shifts[n * 2]},${shifts[n * 2 + 1]}`;
      if (!seen.has(key)) { seen.add(key); list.push(shifts[n * 2], shifts[n * 2 + 1]); }
    }
    hyp.push(Int32Array.from(list));
  }
  const tol = opts.tolerance;
  const dilA = drawingDilate(A.mask, width, height, tol), dilB = drawingDilate(warped, width, height, tol);
  const limit = opts.ignoreTitle ? Math.floor(height * 0.92) : height;
  const cols = Math.ceil(width / DRAWING_TILE), rows = Math.ceil(height / DRAWING_TILE);
  const counts = new Uint32Array(cols * rows);
  const image = new ImageData(width, height);
  const px = image.data;
  const inside = (x, y) => x >= 0 && y >= 0 && x < width && y < height;
  let removed = 0, added = 0, inkA = 0, inkB = 0, rawChanged = 0;
  const state = new Uint8Array(width * height);
  for (let Y = 0; Y < height; Y++) {
    const brow = Math.floor(Y / block) * bx;
    for (let X = 0; X < width; X++) {
      const i = Y * width + X, p = i * 4;
      const h = hyp[brow + Math.floor(X / block)];
      const a = A.mask[i];
      const sx = X + h[0], sy = Y + h[1];
      const b = inside(sx, sy) ? warped[sy * width + sx] : 0;
      let r = 255, g = 255, bl = 255;
      let missingA = false, missingB = false;
      if (a && Y < limit) {
        missingA = true;
        for (let k = 0; k < h.length && missingA; k += 2) {
          const x = X + h[k], y = Y + h[k + 1];
          if (inside(x, y) && dilB[y * width + x]) missingA = false;
        }
      }
      if (b && !missingA && Y < limit) {
        missingB = true;
        for (let k = 0; k < h.length && missingB; k += 2) {
          const x = sx - h[k], y = sy - h[k + 1];
          if (inside(x, y) && dilA[y * width + x]) missingB = false;
        }
      }
      if (a && Y < limit) inkA++;
      if (b && Y < limit) inkB++;
      if (missingA) { state[i] = 1; rawChanged++; }
      else if (missingB) { state[i] = 2; rawChanged++; }
      else if (a || b) { r = g = bl = 150; }
      px[p] = r; px[p + 1] = g; px[p + 2] = bl; px[p + 3] = 255;
    }
  }
  const formatting = opts.ignoreFormatting ? drawingIgnoreFormatting(A, warped, state, local, map, dilA, dilB, opts) : null;
  for (let i = 0; i < state.length; i++) {
    const s = state[i];
    if (!s) continue;
    const p = i * 4, X = i % width, Y = (i - X) / width;
    const tile = Math.floor(Y / DRAWING_TILE) * cols + Math.floor(X / DRAWING_TILE);
    if (s === 1) { px[p] = 220; px[p + 1] = 20; px[p + 2] = 20; removed++; counts[tile]++; }
    else if (s === 2) { px[p] = 0; px[p + 1] = 160; px[p + 2] = 40; added++; counts[tile]++; }
    else { px[p] = 245; px[p + 1] = 165; px[p + 2] = 35; }
  }
  const boxes = drawingClusters(counts, cols, rows, width, height);
  for (const box of boxes) {
    const b = Math.min(by - 1, Math.floor((box.y + box.h / 2) / block)) * bx + Math.min(bx - 1, Math.floor((box.x + box.w / 2) / block));
    box.dx = shifts[b * 2];
    box.dy = shifts[b * 2 + 1];
  }
  return {
    boxes, image, removed, added, moved: local.moved,
    match: inkA + inkB ? 1 - rawChanged / (inkA + inkB) : 1,
    formatting: formatting && { regions: formatting.regions, words: formatting.words }
  };
}

// Groups tiles with enough changed pixels into regions (8-connected); returns pixel boxes, largest first.
function drawingClusters(counts, cols, rows, width, height) {
  const boxes = [];
  const flagged = new Uint8Array(counts.length);
  for (let i = 0; i < counts.length; i++) flagged[i] = counts[i] >= DRAWING_TILE_MIN ? 1 : 0;
  for (let i = 0; i < flagged.length; i++) {
    if (!flagged[i]) continue;
    flagged[i] = 0;
    const queue = [i];
    let minX = i % cols, maxX = minX, minY = Math.floor(i / cols), maxY = minY, sum = 0;
    for (let q = 0; q < queue.length; q++) {
      const x = queue[q] % cols, y = Math.floor(queue[q] / cols);
      sum += counts[queue[q]];
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
        const next = ny * cols + nx;
        if (flagged[next]) { flagged[next] = 0; queue.push(next); }
      }
    }
    if (sum < DRAWING_REGION_MIN) continue;
    const pad = 4;
    const x0 = Math.max(0, minX * DRAWING_TILE - pad), y0 = Math.max(0, minY * DRAWING_TILE - pad);
    const x1 = Math.min(width, (maxX + 1) * DRAWING_TILE + pad), y1 = Math.min(height, (maxY + 1) * DRAWING_TILE + pad);
    boxes.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, pixels: sum });
  }
  boxes.sort((p, q) => q.pixels - p.pixels);
  return boxes;
}

function drawingWordKey(word) {
  return word.normalize('NFKC').toUpperCase().replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u2018\u2019\u2032]/g, "'").replace(/[\u201C\u201D\u2033]/g, '"');
}

// Words of a page's text layer with approximate boxes in render pixels (characters share the item width evenly).
async function drawingWords(doc, sheet, viewport) {
  const page = await doc.getPage(sheet.page + 1);
  const content = await page.getTextContent();
  const words = [];
  for (const item of content.items) {
    if (typeof item.str !== 'string' || !item.str.trim()) continue;
    const [a, b, c, d, e, f] = item.transform;
    const len = Math.hypot(a, b) || 1, ux = a / len, uy = b / len;
    const size = Math.hypot(c, d) || item.height || len;
    const adv = item.width > 0 ? item.width / item.str.length : size * 0.5;
    const re = /\S+/g;
    let m;
    while ((m = re.exec(item.str))) {
      const key = drawingWordKey(m[0]);
      const s0 = m.index * adv, s1 = (m.index + m[0].length) * adv;
      const pts = [[s0, -0.25 * size], [s1, -0.25 * size], [s0, size], [s1, size]]
        .map(([u, v]) => viewport.convertToViewportPoint(e + ux * u - uy * v, f + uy * u + ux * v));
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      words.push({ key, x0: Math.min(...xs) - 1, y0: Math.min(...ys) - 1, x1: Math.max(...xs) + 1, y1: Math.max(...ys) + 1 });
    }
  }
  return words;
}

// Reclassifies changed pixels (state 1 = only in reference, 2 = only in compared page) as formatting-only (state 3) when the
// content is the same: (1) the same word or dimension is on both text layers nearby, so its font, size, spacing or small
// position change is ignored; (2) otherwise, the ink around a changed tile matches after a small nudge (line weight,
// rendering, small offsets). Content with no counterpart (new, removed or edited text and geometry) stays flagged.
function drawingIgnoreFormatting(A, warped, state, local, map, dilA, dilB, opts) {
  const { width: W, height: H } = A;
  const { shifts, bx, by, block } = local;
  const shiftAt = (x, y) => {
    const b = Math.min(by - 1, Math.max(0, Math.floor(y / block))) * bx + Math.min(bx - 1, Math.max(0, Math.floor(x / block)));
    return [shifts[b * 2], shifts[b * 2 + 1]];
  };
  const mark = (r, from) => {
    let n = 0;
    for (let y = Math.max(0, Math.floor(r.y0)); y <= Math.min(H - 1, Math.ceil(r.y1)); y++) {
      for (let x = Math.max(0, Math.floor(r.x0)); x <= Math.min(W - 1, Math.ceil(r.x1)); x++) {
        const i = y * W + x;
        if (state[i] === from) { state[i] = 3; n++; }
      }
    }
    return n;
  };
  let words = 0;
  if (opts.wordsA && opts.wordsB && opts.wordsA.length && opts.wordsB.length) {
    const [sx, ox, sy, oy] = map;
    const byKey = new Map();
    for (const w of opts.wordsB) {
      const xa = sx * w.x0 + ox, xb = sx * w.x1 + ox, ya = sy * w.y0 + oy, yb = sy * w.y1 + oy;
      const r = { x0: Math.min(xa, xb), x1: Math.max(xa, xb), y0: Math.min(ya, yb), y1: Math.max(ya, yb) };
      // r is in warped coordinates; an added pixel at X comes from X + (shift of X's block), so the word can show
      // up under any nearby block shift.
      const cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2;
      const seen = new Set();
      r.shifts = [];
      for (let oy = -1; oy <= 1; oy++) for (let ox2 = -1; ox2 <= 1; ox2++) {
        const [dx, dy] = shiftAt(cx + ox2 * block, cy + oy * block);
        const k = `${dx},${dy}`;
        if (!seen.has(k)) { seen.add(k); r.shifts.push([dx, dy]); }
      }
      if (!byKey.has(w.key)) byKey.set(w.key, []);
      byKey.get(w.key).push(r);
    }
    const markB = (r) => {
      let n = 0;
      for (const [dx, dy] of r.shifts) {
        for (let y = Math.max(0, Math.floor(r.y0 - dy)); y <= Math.min(H - 1, Math.ceil(r.y1 - dy)); y++) {
          for (let x = Math.max(0, Math.floor(r.x0 - dx)); x <= Math.min(W - 1, Math.ceil(r.x1 - dx)); x++) {
            const i = y * W + x;
            if (state[i] !== 2) continue;
            const [hx, hy] = shiftAt(x, y);
            if (hx === dx && hy === dy) { state[i] = 3; n++; }
          }
        }
      }
      return n;
    };
    const radius = Math.max(W, H) * 0.04;
    const pairs = [];
    for (const a of opts.wordsA) {
      const list = byKey.get(a.key);
      if (!list) continue;
      const cx = (a.x0 + a.x1) / 2, cy = (a.y0 + a.y1) / 2;
      for (const b of list) {
        const bcx = (b.x0 + b.x1) / 2, bcy = (b.y0 + b.y1) / 2;
        let d = Infinity;
        for (const [dx, dy] of b.shifts) d = Math.min(d, Math.hypot(bcx - dx - cx, bcy - dy - cy));
        if (d <= radius) pairs.push({ a, b, d });
      }
    }
    pairs.sort((p, q) => p.d - q.d);
    const usedA = new Set(), usedB = new Set();
    for (const { a, b } of pairs) {
      if (usedA.has(a) || usedB.has(b)) continue;
      usedA.add(a); usedB.add(b);
      if (mark(a, 1) + markB(b) > 0) words++;
    }
  }
  // Small-nudge check on each remaining changed tile, using a window of one tile around it.
  const T = DRAWING_TILE, cols = Math.ceil(W / T), rows = Math.ceil(H / T);
  const counts = new Uint32Array(cols * rows);
  for (let i = 0; i < state.length; i++) {
    if (state[i] === 1 || state[i] === 2) { const x = i % W; counts[Math.floor((i - x) / W / T) * cols + Math.floor(x / T)]++; }
  }
  const R = Math.max(4, 2 * opts.tolerance + 2);
  const inside = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
  const nudged = new Uint32Array(cols * rows);
  for (let t = 0; t < counts.length; t++) {
    if (counts[t] < DRAWING_TILE_MIN) continue;
    const tx = t % cols, ty = (t - tx) / cols;
    const [hx, hy] = shiftAt(tx * T + T / 2, ty * T + T / 2);
    const pa = [], pb = [];
    for (let y = Math.max(0, (ty - 1) * T); y < Math.min(H, (ty + 2) * T); y++) {
      for (let x = Math.max(0, (tx - 1) * T); x < Math.min(W, (tx + 2) * T); x++) {
        if (A.mask[y * W + x]) pa.push(x, y);
        const X = x + hx, Y = y + hy;
        if (inside(X, Y) && warped[Y * W + X]) pb.push(X, Y);
      }
    }
    const na = pa.length / 2, nb = pb.length / 2;
    if (na < 12 || nb < 12 || Math.min(na, nb) / Math.max(na, nb) < 0.4) continue;
    const strideA = Math.max(1, Math.floor(na / 400)) * 2, strideB = Math.max(1, Math.floor(nb / 400)) * 2;
    const need = 0.9;
    let ok = false;
    for (let dy = -R; dy <= R && !ok; dy++) {
      for (let dx = -R; dx <= R && !ok; dx++) {
        let hit = 0, n = 0;
        for (let k = 0; k < pa.length; k += strideA, n++) {
          const x = pa[k] + hx + dx, y = pa[k + 1] + hy + dy;
          if (inside(x, y) && dilB[y * W + x]) hit++;
        }
        if (hit < need * n) continue;
        hit = 0; n = 0;
        for (let k = 0; k < pb.length; k += strideB, n++) {
          const x = pb[k] - hx - dx, y = pb[k + 1] - hy - dy;
          if (inside(x, y) && dilA[y * W + x]) hit++;
        }
        ok = hit >= need * n;
      }
    }
    if (ok) nudged[t] = 1;
  }
  for (let t = 0; t < nudged.length; t++) {
    if (!nudged[t]) continue;
    const tx = t % cols, ty = (t - tx) / cols;
    const r = { x0: tx * T, y0: ty * T, x1: Math.min(W, tx * T + T) - 1, y1: Math.min(H, ty * T + T) - 1 };
    mark(r, 1); mark(r, 2);
  }
  // Count formatting-only areas the same way difference regions are counted.
  const fmt = new Uint32Array(cols * rows);
  for (let i = 0; i < state.length; i++) {
    if (state[i] === 3) { const x = i % W; fmt[Math.floor((i - x) / W / T) * cols + Math.floor(x / T)]++; }
  }
  return { regions: drawingClusters(fmt, cols, rows, W, H).length, words };
}

function drawingImageBlob(image) {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext('2d').putImageData(image, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    canvas.width = 0; canvas.height = 0;
    if (blob) resolve(blob); else reject(new Error('Could not encode the overlay image.'));
  }, 'image/png'));
}

function drawingTokens(items) {
  const tokens = [];
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    for (const word of item.str.normalize('NFKC').split(/\s+/)) if (word && /[\p{L}\p{N}]/u.test(word)) tokens.push(word);
  }
  return tokens;
}

// Words, dimensions and notes present on only one of the two pages (multiset difference, order-independent).
function drawingTextDiff(refTokens, otherTokens) {
  if (!refTokens || !otherTokens) return null;
  if (refTokens.length < DRAWING_TEXT_MIN || otherTokens.length < DRAWING_TEXT_MIN) {
    return { skipped: refTokens.length < DRAWING_TEXT_MIN && otherTokens.length < DRAWING_TEXT_MIN ? 'neither page has a text layer' :
      refTokens.length < DRAWING_TEXT_MIN ? 'the reference page has no text layer' : 'the compared page has no text layer' };
  }
  const counts = new Map();
  for (const t of refTokens) counts.set(t, (counts.get(t) || 0) + 1);
  const added = [];
  for (const t of otherTokens) {
    const n = counts.get(t) || 0;
    if (n > 0) counts.set(t, n - 1); else added.push(t);
  }
  const removed = [];
  const left = new Map(counts);
  for (const t of refTokens) {
    const n = left.get(t) || 0;
    if (n > 0) { removed.push(t); left.set(t, n - 1); }
  }
  return { removed, added };
}

function drawingTextSummary(diff, max = 30) {
  if (!diff) return '';
  if (diff.skipped) return `Text not compared: ${diff.skipped} (visual comparison only).`;
  if (!diff.removed.length && !diff.added.length) return 'Text layers contain the same words and dimensions.';
  const list = (items) => items.length ? items.slice(0, max).join('  ') + (items.length > max ? `  ... (+${items.length - max} more)` : '') : 'none';
  return `Text only in reference (${diff.removed.length}): ${list(diff.removed)}. Text only in compared page (${diff.added.length}): ${list(diff.added)}.`;
}

// Compares one compared-file page with its reference page. Boxes are returned in each page's render pixels.
async function compareDrawingSheets(refDoc, refSheet, doc, sheet, opts) {
  const A = await drawingRender(refDoc, refSheet, DRAWING_MAX_PIXELS, opts.ignoreRed);
  const B = await drawingRender(doc, sheet, DRAWING_MAX_PIXELS, opts.ignoreRed);
  A.samples = drawingSamples(A.mask, A.width, A.height, DRAWING_SAMPLES);
  B.samples = drawingSamples(B.mask, B.width, B.height, DRAWING_SAMPLES);
  await tick();
  const reg = drawingRegister(A, B);
  await tick();
  const diffOpts = opts.ignoreFormatting
    ? { ...opts, wordsA: await drawingWords(refDoc, refSheet, A.viewport), wordsB: await drawingWords(doc, sheet, B.viewport) }
    : opts;
  const diff = drawingDifferences(A, B, reg.map, diffOpts);
  const [sx, ox, sy, oy] = reg.map;
  const boxesB = diff.boxes.map((box) => {
    const X = box.x + box.dx, Y = box.y + box.dy;
    const x0 = (X - ox) / sx, x1 = (X + box.w - ox) / sx, y0 = (Y - oy) / sy, y1 = (Y + box.h - oy) / sy;
    return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
  });
  const overlay = await drawingImageBlob(diff.image);
  const scale = Math.sqrt(Math.abs(sx * sy)) * (Math.max(sheet.width, sheet.height) / Math.max(refSheet.width, refSheet.height));
  return {
    boxesA: diff.boxes, boxesB, viewportA: A.viewport, viewportB: B.viewport,
    overlay: { blob: overlay, width: A.width, height: A.height, boxes: diff.boxes },
    registration: { score: reg.score, from: reg.from, scale, map: reg.map, moved: diff.moved, match: diff.match, formatting: diff.formatting },
    removed: diff.removed, added: diff.added
  };
}

function drawingRegistrationText(reg) {
  if (!reg) return '';
  const quality = reg.match >= 0.85 ? 'good' : reg.match >= 0.6 ? 'fair' : 'poor - many differences may be alignment errors or a different drawing';
  return `aligned by ${reg.from} (relative scale ${reg.scale.toFixed(3)})` +
    (reg.moved ? `, ${reg.moved} area(s) shifted locally to follow moved views` : '') +
    `; ${Math.round(reg.match * 100)}% of line work matched (${quality})` +
    (reg.formatting && reg.formatting.regions ? `; ${reg.formatting.regions} formatting-only area(s) ignored${reg.formatting.words ? ` (${reg.formatting.words} identical word(s) restyled or nudged)` : ''}` : '');
}

// Appends one overlay page per compared pair: grey = unchanged, red = only in reference, green = only in the compared file.
async function appendDrawingOverlays(out, fonts, analysis) {
  const { rgb } = PDFLib;
  const rows = analysis.rows.filter((row) => row.overlay);
  for (let k = 0; k < rows.length; k++) {
    const row = rows[k];
    el('mergeStatus').textContent = `Adding overlay ${k + 1} of ${rows.length}...`;
    await tick();
    const png = await out.embedPng(new Uint8Array(await row.overlay.blob.arrayBuffer()));
    const refSheet = analysis.files[analysis.ref].sheets[row.refPage];
    const W = Math.max(612, refSheet.width), scale = W / row.overlay.width;
    const size = Math.max(9, W / 110);
    const header = Math.ceil(size * 4.2);
    const H = row.overlay.height * scale + header;
    const page = out.addPage([W, H]);
    const title = `Overlay: ${analysis.files[analysis.ref].name} p${row.refPage + 1} (reference) vs ${analysis.files[row.target].name} p${row.targetPage + 1}`;
    page.drawText(winAnsi(title).slice(0, 200), { x: 12, y: H - size - 6, size, font: fonts.bold, color: rgb(0.1, 0.1, 0.1) });
    const small = { x: 12, size: size * 0.8, font: fonts.regular, color: rgb(0.25, 0.25, 0.25) };
    const ids = row.overlay.ids || [];
    const boxes = row.overlay.boxes.filter((b, k) => !wiringIsDismissed(analysis, ids[k]));
    page.drawText(winAnsi(`Red = only in reference; green = only in compared file; grey = unchanged; amber = same content, formatting differs (not flagged); purple = difference regions (${boxes.length}${boxes.length < row.overlay.boxes.length ? `, ${row.overlay.boxes.length - boxes.length} dismissed` : ''}).`).slice(0, 240),
      { ...small, y: H - size * 2.3 - 6 });
    page.drawText(winAnsi(`${drawingRegistrationText(row.registration)}.`).slice(0, 240), { ...small, y: H - size * 3.4 - 6 });
    page.drawImage(png, { x: 0, y: 0, width: W, height: H - header });
    for (const b of boxes) {
      page.drawRectangle({ x: b.x * scale, y: (row.overlay.height - b.y - b.h) * scale, width: b.w * scale, height: b.h * scale,
        borderColor: rgb(0.5, 0.2, 0.85), borderWidth: Math.max(1.2, W / 1200), borderOpacity: 0.95 });
    }
  }
}
