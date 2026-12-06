// Page alignment: pairs each file's pages with the reference file's pages by content,
// detects pages whose order differs from the reference, and builds side-by-side groups.
const ALIGN_MIN_SCORE = 0.35;
const ALIGN_TOP = 4;
const ALIGN_COMMON_PAGES = 200;

function addToBag(bag, key, count = 1) {
  if (key) bag.set(key, (bag.get(key) || 0) + count);
}

function textBag(strings) {
  const bag = new Map();
  for (const str of strings) {
    for (const word of String(str).normalize('NFKC').toLowerCase().split(/\s+/)) addToBag(bag, word);
  }
  return bag;
}

function standardPageBags(info, analysis) {
  const bags = Array.from({ length: info.pages }, () => new Map());
  for (const tok of info.tokens) if (bags[tok.page]) addToBag(bags[tok.page], tok.t.toLowerCase());
  for (const pl of info.placements) {
    const inst = analysis.instances[pl.inst];
    if (bags[pl.page] && inst) addToBag(bags[pl.page], `\u0000image:${inst.group === undefined ? inst.exact : 'g' + inst.group}`, 3);
  }
  return bags;
}

function pageVectors(bagsA, bagsB) {
  const df = new Map();
  for (const bag of bagsA) for (const key of bag.keys()) df.set(key, (df.get(key) || 0) + 1);
  for (const bag of bagsB) for (const key of bag.keys()) df.set(key, (df.get(key) || 0) + 1);
  const n = bagsA.length + bagsB.length;
  const vector = (bag) => {
    const out = new Map();
    let norm = 0;
    for (const [key, count] of bag) {
      const weight = (1 + Math.log(count)) * Math.log(1 + n / df.get(key));
      out.set(key, weight);
      norm += weight * weight;
    }
    norm = Math.sqrt(norm);
    if (norm > 0) for (const [key, weight] of out) out.set(key, weight / norm);
    return out;
  };
  return { a: bagsA.map(vector), b: bagsB.map(vector) };
}

function vectorCosine(a, b) {
  if (a.size > b.size) [a, b] = [b, a];
  let dot = 0;
  for (const [key, weight] of a) {
    const other = b.get(key);
    if (other) dot += weight * other;
  }
  return dot;
}

function bagCosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (const [key, count] of a) {
    na += count * count;
    const other = b.get(key);
    if (other) dot += count * other;
  }
  for (const count of b.values()) nb += count * count;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

// Returns Map(refPage -> {page, score, method}). Fixed pairs (e.g. wiring sheet IDs) are kept;
// remaining pages are paired greedily by TF-IDF cosine similarity, preferring similar relative position on ties.
function alignPages(bagsA, bagsB, fixed) {
  const nA = bagsA.length, nB = bagsB.length;
  const pairs = new Map(), usedB = new Set();
  const { a: va, b: vb } = pageVectors(bagsA, bagsB);
  for (const f of fixed || []) {
    if (pairs.has(f.ref) || usedB.has(f.target) || f.target >= nB) continue;
    pairs.set(f.ref, { page: f.target, score: vectorCosine(va[f.ref], vb[f.target]), method: f.method });
    usedB.add(f.target);
  }
  const postings = new Map();
  vb.forEach((vector, j) => {
    if (usedB.has(j)) return;
    for (const [key, weight] of vector) {
      if (!postings.has(key)) postings.set(key, []);
      postings.get(key).push(j, weight);
    }
  });
  const acc = new Float64Array(nB);
  const candidates = [];
  for (let i = 0; i < nA; i++) {
    if (pairs.has(i) || !va[i].size) continue;
    const touched = [];
    for (const [key, weight] of va[i]) {
      const list = postings.get(key);
      if (!list) continue;
      for (let q = 0; q < list.length; q += 2) {
        const j = list[q];
        if (acc[j] === 0) touched.push(j);
        acc[j] += weight * list[q + 1];
      }
    }
    const rank = (j) => acc[j] - 0.01 * Math.abs(i / nA - j / nB);
    touched.sort((x, y) => rank(y) - rank(x));
    for (const j of touched.slice(0, ALIGN_TOP)) {
      if (acc[j] >= ALIGN_MIN_SCORE) candidates.push({ i, j, score: Math.min(1, acc[j]), rank: rank(j) });
    }
    for (const j of touched) acc[j] = 0;
  }
  candidates.sort((x, y) => y.rank - x.rank);
  for (const c of candidates) {
    if (pairs.has(c.i) || usedB.has(c.j)) continue;
    pairs.set(c.i, { page: c.j, score: c.score, method: 'content similarity' });
    usedB.add(c.j);
  }
  for (let i = 0; i < Math.min(nA, nB); i++) {
    if (!pairs.has(i) && !usedB.has(i) && !va[i].size && !vb[i].size) {
      pairs.set(i, { page: i, score: null, method: 'page position (no text on either page)' });
      usedB.add(i);
    }
  }
  return pairs;
}

// Marks pairs outside the longest run that keeps the reference order as out of order.
function markPageOrder(pairs) {
  const list = [...pairs].map(([ref, pair]) => ({ ref, pair })).sort((x, y) => x.ref - y.ref);
  const tails = [], prev = new Int32Array(list.length).fill(-1);
  for (let k = 0; k < list.length; k++) {
    const t = list[k].pair.page;
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[tails[mid]].pair.page < t) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[k] = tails[lo - 1];
    tails[lo] = k;
  }
  const keep = new Set();
  for (let k = tails.length ? tails[tails.length - 1] : -1; k !== -1; k = prev[k]) keep.add(k);
  const moved = [];
  list.forEach((item, k) => {
    item.pair.outOfOrder = !keep.has(k);
    if (item.pair.outOfOrder) moved.push({ ref: item.ref, target: item.pair.page });
  });
  return moved;
}

// bags[i] = page bags per file; fixed[i] = fixed pairs for target i; keys[i][p] = optional sheet key.
// refPages limits the reference groups built (all pages when null). Pages of the other files that match
// no reference page are grouped by similarity and always placed after the reference groups.
async function buildAlignment(bags, ref, fixed, refPages, keys = null) {
  const n = bags.length;
  const targets = bags.map(() => null);
  for (let i = 0; i < n; i++) {
    if (i === ref) continue;
    progress(`Matching pages: file ${i + 1} of ${n}`);
    await tick();
    const pairs = alignPages(bags[ref], bags[i], fixed ? fixed[i] : []);
    const moved = markPageOrder(pairs);
    const reverse = new Map();
    for (const [r, pair] of pairs) reverse.set(pair.page, r);
    const unmatchedTarget = [], unmatchedRef = [];
    for (let p = 0; p < bags[i].length; p++) if (!reverse.has(p)) unmatchedTarget.push(p);
    for (let p = 0; p < bags[ref].length; p++) if (!pairs.has(p)) unmatchedRef.push(p);
    targets[i] = { pairs, reverse, moved, unmatchedTarget, unmatchedRef };
  }
  const allPages = !refPages || refPages.length === bags[ref].length;
  const pages = refPages || bags[ref].map((_, p) => p);
  const groups = pages.map((r) => ({ ref: r, cells: bags.map((_, i) => i === ref ? r : (targets[i].pairs.has(r) ? targets[i].pairs.get(r).page : null)) }));
  progress('Grouping pages that are not in the reference');
  await tick();
  const extras = clusterUnmatched(bags, ref, targets, keys);
  return { ref, targets, groups: groups.concat(extras), extras, allPages };
}

// Groups the pages of the non-reference files that match no reference page: pages with the same
// sheet key, or similar content (TF-IDF cosine >= ALIGN_MIN_SCORE), share a group, at most one page per file.
// Strongest links are joined first, so the result does not depend on file order.
function clusterUnmatched(bags, ref, targets, keys) {
  const nodes = [];
  targets.forEach((t, i) => { if (t) for (const p of t.unmatchedTarget) nodes.push({ file: i, page: p }); });
  if (!nodes.length) return [];
  const { a: vectors } = pageVectors(nodes.map((nd) => bags[nd.file][nd.page]), []);
  const edges = [];
  const byKey = new Map();
  nodes.forEach((nd, k) => {
    const key = keys && keys[nd.file] ? keys[nd.file][nd.page] : null;
    if (!key) return;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(k);
  });
  for (const list of byKey.values()) {
    for (let x = 0; x < list.length; x++) for (let y = x + 1; y < list.length; y++) {
      if (nodes[list[x]].file !== nodes[list[y]].file) edges.push({ a: list[x], b: list[y], score: 2, how: 'sheet ID' });
    }
  }
  const postings = new Map();
  vectors.forEach((vector, k) => {
    for (const [key, weight] of vector) {
      if (!postings.has(key)) postings.set(key, []);
      postings.get(key).push(k, weight);
    }
  });
  const acc = new Float64Array(nodes.length);
  // Words on most of many pages carry little weight; skipping them keeps large runs fast.
  const commonLimit = Math.max(ALIGN_COMMON_PAGES, nodes.length / 2);
  vectors.forEach((vector, k) => {
    const touched = [];
    for (const [key, weight] of vector) {
      const list = postings.get(key);
      if (!list || list.length / 2 > commonLimit) continue;
      for (let q = 0; q < list.length; q += 2) {
        const j = list[q];
        if (j <= k || nodes[j].file === nodes[k].file) continue;
        if (acc[j] === 0) touched.push(j);
        acc[j] += weight * list[q + 1];
      }
    }
    for (const j of touched) {
      if (acc[j] >= ALIGN_MIN_SCORE) edges.push({ a: k, b: j, score: Math.min(1, acc[j]), how: 'content similarity' });
      acc[j] = 0;
    }
  });
  edges.sort((x, y) => y.score - x.score);
  const parent = nodes.map((_, k) => k);
  const members = nodes.map((nd, k) => new Map([[nd.file, k]]));
  const info = nodes.map(() => ({ score: Infinity, how: new Set() }));
  const find = (k) => (parent[k] === k ? k : (parent[k] = find(parent[k])));
  for (const e of edges) {
    const ra = find(e.a), rb = find(e.b);
    if (ra === rb) continue;
    if ([...members[rb].keys()].some((f) => members[ra].has(f))) continue;
    parent[rb] = ra;
    for (const [f, k] of members[rb]) members[ra].set(f, k);
    info[ra].score = Math.min(info[ra].score, info[rb].score, e.score);
    for (const h of info[rb].how) info[ra].how.add(h);
    info[ra].how.add(e.how);
  }
  const out = [];
  nodes.forEach((_, k) => {
    if (find(k) !== k) return;
    const cells = bags.map(() => null);
    for (const [f, m] of members[k]) cells[f] = nodes[m].page;
    const size = members[k].size;
    out.push({ ref: null, cells, size, how: [...info[k].how].join(' and '),
      score: size > 1 && info[k].score <= 1 ? info[k].score : null });
  });
  // Pages found in several files first, then in file and page order.
  const firstFile = (g) => g.cells.findIndex((p) => p !== null);
  out.sort((x, y) => (y.size > 1) - (x.size > 1) || firstFile(x) - firstFile(y) || x.cells[firstFile(x)] - y.cells[firstFile(y)]);
  return out;
}

function alignmentLines(analysis) {
  const al = analysis.alignment, files = analysis.files, lines = [];
  if (!al) return lines;
  const refName = files[al.ref].name;
  for (let i = 0; i < files.length; i++) {
    const t = al.targets[i];
    if (!t) continue;
    const list = (pages, limit = 40) => pages.slice(0, limit).map((p) => p + 1).join(', ') + (pages.length > limit ? `, ... (${pages.length} total)` : '');
    const items = [`${t.pairs.size} of ${files[al.ref].pages} reference page(s) matched to a page of this file.`];
    if (t.moved.length) {
      const shown = t.moved.slice(0, 40).map((m) => `p${m.target + 1} (matches reference p${m.ref + 1})`).join(', ');
      items.push(`${t.moved.length} page(s) out of order compared with ${refName}: ${shown}${t.moved.length > 40 ? ', ...' : ''}.`);
    } else if (t.pairs.size) items.push('Matched pages are in the same order as the reference.');
    if (t.unmatchedTarget.length) items.push(`Pages with no matching reference page: ${list(t.unmatchedTarget)}.`);
    if (t.unmatchedRef.length) items.push(`Reference pages with no matching page here: ${list(t.unmatchedRef)}.`);
    lines.push({ name: files[i].name, items, moved: t.moved.length });
  }
  return lines;
}

// One line per group of pages not found in the reference.
function extraGroupLines(analysis) {
  const al = analysis.alignment, files = analysis.files;
  if (!al || !al.extras) return [];
  return al.extras.map((g, k) => {
    const pages = g.cells.map((p, i) => (p === null ? null : `${files[i].name} p${p + 1}`)).filter(Boolean).join(', ');
    const how = g.size > 1 ? ` - similar in ${g.size} files (${g.how}${g.score !== null ? ' ' + Math.round(g.score * 100) + '%' : ''})` : ' - only in this file';
    const diff = g.compare ? `; ${g.compare}` : '';
    return `Group ${k + 1}: ${pages}${how}${diff}`;
  });
}

function extraGroupsIntro(analysis) {
  const al = analysis.alignment;
  const shared = al.extras.filter((g) => g.size > 1).length;
  return `${al.extras.length} group(s) of pages not found in the reference ${analysis.files[al.ref].name}; ${shared} of them have similar pages in more than one file. In the side-by-side merged PDF they follow all reference pages.`;
}

function alignBasis(analysis, standard) {
  if (analysis.mode !== 'wiring') return standard;
  return analysis.opts && analysis.opts.drawing ? ' (by drawing appearance, plus words when every file has a text layer)' : ' (sheet IDs first, then page content)';
}

function renderAlignment(analysis) {
  const box = el('alignmentResults');
  const al = analysis.alignment;
  if (!al) { box.innerHTML = ''; return; }
  const lines = alignmentLines(analysis);
  const extras = extraGroupLines(analysis);
  box.innerHTML = `<h3>Page matching and order</h3><p class="muted">Each file's pages were matched to the most similar page of the reference, <strong>${esc(analysis.files[al.ref].name)}</strong>${alignBasis(analysis, ' (by words and shared images)')}. A page is out of order when its position breaks the reference sequence.</p>` +
    lines.map((l) => `<p><strong>${esc(l.name)}</strong>${l.moved ? ' <span class="badge-warn">out of order</span>' : ''}</p><ul class="muted">${l.items.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>`).join('') +
    (extras.length ? `<h4>Pages not in the reference</h4><p class="muted">${esc(extraGroupsIntro(analysis))}</p><ul class="muted">${extras.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : '');
}

function writeAlignmentSummary(out, fonts, analysis, layout) {
  const { rgb } = PDFLib;
  const W = 612, H = 792, M = 50;
  let page, y;
  const write = (text, size = 9, bold = false, indent = 0, color = [0.1, 0.1, 0.1]) => {
    const font = bold ? fonts.bold : fonts.regular;
    for (const line of wrapText(font, winAnsi(text), size, W - 2 * M - indent)) {
      if (!page || y - size < M) { page = out.addPage([W, H]); y = H - M; }
      page.drawText(line, { x: M + indent, y: y - size, size, font, color: rgb(...color) });
      y -= size * 1.35;
    }
    y -= 3;
  };
  const al = analysis.alignment;
  write('Page matching and order', 16, true);
  write(`Reference: ${analysis.files[al.ref].name}. Each page of the other files was matched to the most similar reference page${alignBasis(analysis, ' (words and shared images)')}. Pages whose position breaks the reference sequence are reported as out of order.`, 10);
  if (layout === 'side') {
    write('The pages that follow show, on each sheet, the reference page and the matching page of every other file. A red frame marks an out-of-order page; a grey panel means no matching page was found. Pages that match no reference page come at the end, labeled NOT IN REFERENCE; similar pages from different files share a sheet.', 10);
    write(analysis.mode === 'wiring' ? 'Purple boxes: visible differences found by the page-to-page visual comparison. On NOT IN REFERENCE sheets, pages are compared with the first page on the sheet.' :
      'Highlights compare each page only with the other pages on the same sheet: red = word on no other page of the sheet, orange = word on some but not all of them. Image boxes: green = image found in another file, red = image found in no other file.', 10);
  }
  for (const l of alignmentLines(analysis)) {
    write(l.name, 11, true);
    for (const item of l.items) write(item, 9, false, 12, /out of order/.test(item) && l.moved ? [0.75, 0.1, 0.1] : [0.1, 0.1, 0.1]);
  }
  const extras = extraGroupLines(analysis);
  if (extras.length) {
    write('Pages not in the reference', 11, true);
    write(extraGroupsIntro(analysis), 9, false, 12);
    for (const line of extras) write(line, 9, false, 12);
  }
}

// Side-by-side sheet: every file's matching page of one group drawn on a single page.
function drawSideBySide(out, fonts, analysis, group, gIndex, gTotal, embeds, describeCell) {
  const { rgb, degrees } = PDFLib;
  const n = analysis.files.length, ref = analysis.alignment.ref;
  const order = [ref, ...analysis.files.map((_, i) => i).filter((i) => i !== ref)];
  const cols = n <= 3 ? n : n === 4 ? 2 : n <= 6 ? 3 : 4, rowsN = Math.ceil(n / cols);
  const M = 18, GAP = 12, TITLE = 26, HEAD = 30;
  let cellW = 0, cellH = 0;
  for (const i of order) {
    const e = group.cells[i] === null ? null : embeds.get(`${i}:${group.cells[i]}`);
    if (!e) continue;
    const quarter = e.rot % 180 !== 0;
    cellW = Math.max(cellW, quarter ? e.emb.height : e.emb.width);
    cellH = Math.max(cellH, quarter ? e.emb.width : e.emb.height);
  }
  if (!cellW) { cellW = 792; cellH = 612; }
  const W = 2 * M + cols * cellW + (cols - 1) * GAP;
  const H = 2 * M + TITLE + rowsN * (HEAD + cellH) + (rowsN - 1) * GAP;
  const page = out.addPage([W, H]);
  const dark = rgb(0.1, 0.1, 0.1);
  const title = group.ref === null ? `Group ${gIndex + 1} of ${gTotal} - NOT IN REFERENCE - ` + (group.size > 1 ?
    `similar pages in ${group.size} files (${group.how}${group.score !== null ? ' ' + Math.round(group.score * 100) + '%' : ''})` : 'page found in only one file') :
    `Group ${gIndex + 1} of ${gTotal} - reference page ${group.ref + 1}${describeCell.refLabel ? ' - ' + describeCell.refLabel(group.ref) : ''}`;
  page.drawText(winAnsi(title), { x: M, y: H - M - 14, size: 14, font: fonts.bold, color: dark });
  order.forEach((i, k) => {
    const col = k % cols, row = Math.floor(k / cols);
    const x = M + col * (cellW + GAP);
    const top = H - M - TITLE - row * (HEAD + cellH + GAP);
    const info = describeCell(i, group);
    const warn = info.outOfOrder;
    page.drawRectangle({ x, y: top - HEAD - cellH, width: cellW, height: HEAD + cellH,
      borderColor: warn ? rgb(0.8, 0.1, 0.1) : rgb(0.6, 0.6, 0.6), borderWidth: warn ? 3 : 1 });
    page.drawRectangle({ x, y: top - HEAD, width: cellW, height: HEAD, color: warn ? rgb(1, 0.9, 0.9) : rgb(0.95, 0.96, 0.97) });
    const fit = (text, font, size) => {
      let s = winAnsi(text);
      while (s.length > 4 && font.widthOfTextAtSize(s, size) > cellW - 12) s = s.slice(0, -4) + '...';
      return s;
    };
    page.drawText(fit(info.line1, fonts.bold, 10), { x: x + 6, y: top - 13, size: 10, font: fonts.bold, color: dark });
    page.drawText(fit(info.line2, fonts.regular, 8.5), { x: x + 6, y: top - 25, size: 8.5, font: fonts.regular, color: warn ? rgb(0.75, 0.1, 0.1) : dark });
    const e = group.cells[i] === null ? null : embeds.get(`${i}:${group.cells[i]}`);
    if (!e) {
      page.drawRectangle({ x: x + 1, y: top - HEAD - cellH + 1, width: cellW - 2, height: cellH - 2, color: rgb(0.93, 0.93, 0.93) });
      page.drawText(winAnsi(info.empty || 'No matching page'), { x: x + 12, y: top - HEAD - cellH / 2, size: 14, font: fonts.bold, color: rgb(0.45, 0.45, 0.45) });
      return;
    }
    const w = e.emb.width, h = e.emb.height, quarter = e.rot % 180 !== 0;
    const dw = quarter ? h : w, dh = quarter ? w : h;
    const s = Math.min(cellW / dw, cellH / dh);
    const px = x + (cellW - dw * s) / 2, py = top - HEAD - cellH + (cellH - dh * s) / 2;
    const placement = e.rot === 90 ? { x: px, y: py + w * s, rotate: degrees(-90) } :
      e.rot === 180 ? { x: px + w * s, y: py + h * s, rotate: degrees(180) } :
      e.rot === 270 ? { x: px + h * s, y: py, rotate: degrees(90) } : { x: px, y: py };
    page.drawPage(e.emb, { ...placement, xScale: s, yScale: s });
  });
}

async function buildSideBySide(out, fonts, analysis, sources, drawPageOverlays, describeCell) {
  const { PDFName, PDFArray, PDFRef } = PDFLib;
  const groups = analysis.alignment.groups;
  const needed = new Map();
  for (const g of groups) g.cells.forEach((p, i) => {
    if (p === null) return;
    if (!needed.has(i)) needed.set(i, new Set());
    needed.get(i).add(p);
  });
  const embeds = new Map(), orphans = [];
  for (const s of sources) {
    const pages = [...(needed.get(s.index) || [])].filter((p) => p < s.doc.getPageCount()).sort((a, b) => a - b);
    if (!pages.length) continue;
    el('mergeStatus').textContent = `Preparing pages: ${analysis.files[s.index].name}`;
    await tick();
    const copies = await out.copyPages(s.doc, pages);
    for (let k = 0; k < copies.length; k++) {
      const copy = copies[k];
      drawPageOverlays(copy, s.index, pages[k]);
      const emb = await out.embedPage(copy);
      await emb.embed();
      embeds.set(`${s.index}:${pages[k]}`, { emb, rot: ((copy.getRotation().angle % 360) + 360) % 360 });
      orphans.push(copy);
      if (k % 20 === 19) {
        el('mergeStatus').textContent = `Preparing pages: ${analysis.files[s.index].name} (${k + 1} of ${copies.length})`;
        await tick();
      }
    }
  }
  // The embedded form XObjects hold re-encoded copies of the page content, so drop the unused originals.
  const dropped = new Set();
  for (const copy of orphans) {
    const contents = copy.node.get(PDFName.of('Contents'));
    const refs = contents instanceof PDFRef ? [contents] : contents instanceof PDFArray ? contents.asArray() : [];
    for (const r of [...refs, copy.ref]) {
      if (r instanceof PDFRef && !dropped.has(r.tag)) { dropped.add(r.tag); out.context.delete(r); }
    }
  }
  for (let g = 0; g < groups.length; g++) {
    drawSideBySide(out, fonts, analysis, groups[g], g, groups.length, embeds, describeCell);
    if (g % 20 === 19) {
      el('mergeStatus').textContent = `Building side-by-side pages: ${g + 1} of ${groups.length}`;
      await tick();
    }
  }
}
