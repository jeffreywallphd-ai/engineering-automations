const WIRING_MAX_PIXELS = 1584;
const WIRING_TILE = 24;
const WIRING_COLOR_DELTA = 40;
const WIRING_MIN_PIXELS = 2;
const WIRING_BATCH_PAGES = 25;

function checkWiringCancellation() {
  if (app.cancelWiring) {
    const error = new Error('Wiring comparison cancelled.');
    error.name = 'WiringCancelled';
    throw error;
  }
}

function wiringPageSelection(value, total) {
  if (!value.trim()) return Array.from({ length: total }, (_, i) => i);
  const pages = new Set();
  for (const part of value.split(',')) {
    const match = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!match) throw new Error('Invalid reference page range. Use, for example, 1-10, 15.');
    const first = Number(match[1]), last = Number(match[2] || match[1]);
    if (first < 1 || last < first || last > total) throw new Error(`Reference pages must be between 1 and ${total}.`);
    for (let n = first; n <= last; n++) pages.add(n - 1);
  }
  return [...pages].sort((a, b) => a - b);
}

function wiringSheet(items, viewport) {
  const text = items.filter((item) => typeof item.str === 'string' && item.str.trim()).map((item) => {
    const transform = pdfjsLib.Util.transform(viewport.transform, item.transform);
    return { text: item.str.trim(), x: transform[4], y: transform[5] };
  });
  const diagrams = text.filter((item) => /^diagram\s+\d+\s+of\s+\d+$/i.test(item.text) && item.y > viewport.height * 0.8);
  if (diagrams.length !== 1) return { key: null, title: '' };
  const diagram = diagrams[0];
  const codes = text.filter((item) => /^[a-z]{2}\d{2}$/i.test(item.text) &&
    Math.abs(item.y - diagram.y) < 5 && item.x < diagram.x && diagram.x - item.x < 100);
  if (codes.length !== 1) return { key: null, title: '' };
  const title = text.filter((item) => item.y < diagram.y - 2 && item.y > diagram.y - 30 &&
    item.x > diagram.x - 120 && item.x < diagram.x + 150)
    .map((item) => item.text.toLowerCase().replace(/\s+/g, ' ')).sort().join(' | ');
  const number = Number(diagram.text.match(/\d+/)[0]);
  return { key: `${codes[0].text.toUpperCase()} / ${number}`, title };
}

async function indexWiringPdf(src, index, doc, opts = {}) {
  const info = { index, name: src.name, pages: doc.numPages, sheets: [], marks: new Map() };
  for (let p = 0; p < doc.numPages; p++) {
    checkWiringCancellation();
    progress(`Indexing ${opts.drawing ? 'drawings' : 'sheets'}: ${src.name}, page ${p + 1} of ${doc.numPages}`);
    try {
      const page = await doc.getPage(p + 1);
      let sheet;
      try {
        const viewport = page.getViewport({ scale: 1 });
        if (!(viewport.width > 0 && viewport.height > 0)) throw new Error('Invalid page dimensions.');
        const text = await page.getTextContent();
        sheet = { page: p, ...wiringSheet(text.items, viewport), width: viewport.width, height: viewport.height,
          words: textBag(text.items.map((item) => item.str || '')) };
        if (opts.drawing) sheet.tokens = drawingTokens(text.items);
      } finally {
        page.cleanup();
      }
      if (opts.drawing) sheet.visual = await drawingFingerprint(doc, sheet, opts.ignoreRed);
      info.sheets.push(sheet);
    } catch (err) {
      if (err && err.name === 'WiringCancelled') throw err;
      console.warn(`Could not index page ${p + 1} of ${src.name}.`, err);
      info.sheets.push({ page: p, key: null, title: '', error: describeError(err), words: new Map() });
    }
    if (p % 10 === 9 || opts.drawing) await tick();
  }
  return info;
}

// Drawing mode pairs pages by their visual fingerprint, plus their words when every file has a text layer.
function drawingPairingBags(infos) {
  const hasText = infos.every((info) => info.sheets.filter((s) => s.tokens && s.tokens.length >= DRAWING_TEXT_MIN).length * 2 >= info.sheets.length);
  return infos.map((info) => info.sheets.map((sheet) => {
    const bag = new Map(sheet.visual || []);
    if (hasText) for (const [key, count] of sheet.words || []) bag.set(key, count);
    return bag;
  }));
}

// Compares a drawing page with its reference page and records the difference marks on both. Returns the row fields to set.
async function compareDrawingPair(refDoc, refInfo, refSheet, doc, info, sheet, opts) {
  const result = await compareDrawingSheets(refDoc, refSheet, doc, sheet, opts);
  const ids = wiringDiffIds(result.boxesA.length);
  addWiringMarks(refInfo, refSheet.page, result.boxesA, result.viewportA, ids);
  addWiringMarks(info, sheet.page, result.boxesB, result.viewportB, ids);
  result.overlay.ids = ids;
  return { status: result.boxesA.length ? 'Differences found' : 'No visible differences detected', regions: result.boxesA.length, diffIds: ids,
    overlay: result.overlay, registration: result.registration, textDiff: drawingTextDiff(refSheet.tokens, sheet.tokens) };
}

function wiringCandidates(info) {
  const byKey = new Map();
  for (const sheet of info.sheets) {
    if (!sheet.key || sheet.error) continue;
    if (!byKey.has(sheet.key)) byKey.set(sheet.key, []);
    byKey.get(sheet.key).push(sheet);
  }
  return byKey;
}

function wiringMatch(sheet, refIndex, target, targetIndex) {
  if (sheet.error) return { status: 'Reference page unreadable' };
  if (!sheet.key) return { status: 'No sheet ID; no similar page found' };
  const references = refIndex.get(sheet.key) || [];
  const candidates = targetIndex.get(sheet.key) || [];
  if (!candidates.length) return { status: target.sheets.some((item) => item.error) ?
    'No matching sheet ID; some target pages unreadable' : 'No matching sheet ID' };
  if (references.length === 1 && candidates.length === 1) return { sheet: candidates[0], method: 'sheet ID' };
  const sameTitle = candidates.filter((candidate) => sheet.title && candidate.title === sheet.title);
  const sameReferenceTitle = references.filter((candidate) => sheet.title && candidate.title === sheet.title);
  if (sameTitle.length === 1 && sameReferenceTitle.length === 1) return { sheet: sameTitle[0], method: 'sheet ID and title' };
  return { status: 'Ambiguous sheet ID/title' };
}

async function renderWiringPage(doc, sheet, width, height) {
  const page = await doc.getPage(sheet.page + 1);
  let canvas;
  try {
    const base = page.getViewport({ scale: 1 });
    const scale = width / base.width;
    const viewport = page.getViewport({ scale });
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Unable to create a canvas for diagram rendering.');
    await page.render({ canvasContext: context, viewport, background: 'rgb(255,255,255)' }).promise;
    return { pixels: context.getImageData(0, 0, width, height).data, viewport };
  } finally {
    if (canvas) { canvas.width = 0; canvas.height = 0; }
    page.cleanup();
  }
}

function wiringDifferences(a, b, width, height, ignoreTitle) {
  const cols = Math.ceil(width / WIRING_TILE), rows = Math.ceil(height / WIRING_TILE);
  const counts = new Uint32Array(cols * rows);
  const limit = ignoreTitle ? Math.floor(height * 0.92) : height;
  for (let y = 0; y < limit; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const delta = Math.max(Math.abs(a[p] - b[p]), Math.abs(a[p + 1] - b[p + 1]), Math.abs(a[p + 2] - b[p + 2]));
      if (delta > WIRING_COLOR_DELTA) counts[Math.floor(y / WIRING_TILE) * cols + Math.floor(x / WIRING_TILE)]++;
    }
  }
  const cells = new Uint8Array(counts.length);
  for (let i = 0; i < counts.length; i++) cells[i] = counts[i] >= WIRING_MIN_PIXELS ? 1 : 0;
  const boxes = [];
  for (let i = 0; i < cells.length; i++) {
    if (!cells[i]) continue;
    cells[i] = 0;
    const queue = [i];
    let minX = i % cols, maxX = minX, minY = Math.floor(i / cols), maxY = minY;
    for (let q = 0; q < queue.length; q++) {
      const x = queue[q] % cols, y = Math.floor(queue[q] / cols);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
        const next = ny * cols + nx;
        if (cells[next]) { cells[next] = 0; queue.push(next); }
      }
    }
    boxes.push({ x: minX * WIRING_TILE, y: minY * WIRING_TILE,
      w: Math.min(width, (maxX + 1) * WIRING_TILE) - minX * WIRING_TILE,
      h: Math.min(limit, (maxY + 1) * WIRING_TILE) - minY * WIRING_TILE });
  }
  return boxes;
}

function wiringPdfBox(box, viewport) {
  const points = [
    viewport.convertToPdfPoint(box.x, box.y),
    viewport.convertToPdfPoint(box.x + box.w, box.y),
    viewport.convertToPdfPoint(box.x, box.y + box.h),
    viewport.convertToPdfPoint(box.x + box.w, box.y + box.h)
  ];
  const xs = points.map((point) => point[0]), ys = points.map((point) => point[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

// Marks that share an id are the same difference region on the reference and compared page.
function addWiringMarks(info, page, boxes, viewport, ids) {
  if (!info.marks.has(page)) info.marks.set(page, []);
  info.marks.get(page).push(...boxes.map((box, k) => ({ ...wiringPdfBox(box, viewport), id: ids ? ids[k] : null })));
}

let wiringDiffSeq = 0;
function wiringDiffIds(count) {
  return Array.from({ length: count }, () => ++wiringDiffSeq);
}

function wiringIsDismissed(analysis, id) {
  return id != null && !!analysis.dismissed && analysis.dismissed.has(id);
}

function wiringLiveMarks(analysis, info, pageIndex) {
  return (info.marks.get(pageIndex) || []).filter((m) => !wiringIsDismissed(analysis, m.id));
}

function wiringLiveRegions(analysis, row) {
  return row.diffIds ? row.diffIds.filter((id) => !wiringIsDismissed(analysis, id)).length : (row.regions || 0);
}

// Status after user dismissals: a row whose regions were all dismissed no longer counts as changed.
function wiringRowStatus(analysis, row) {
  if (row.status !== 'Differences found' || !row.diffIds) return `${row.status}${row.regions ? ` (${row.regions} region(s))` : ''}`;
  const live = wiringLiveRegions(analysis, row), dismissed = row.diffIds.length - live;
  if (!live) return `No differences remaining (${dismissed} dismissed)`;
  return `Differences found (${live} region(s)${dismissed ? `, ${dismissed} dismissed` : ''})`;
}

function wiringRowChanged(analysis, row) {
  return row.status === 'Differences found' && wiringLiveRegions(analysis, row) > 0;
}

// Pages not in the reference that were grouped with similar pages of other files: each page is
// visually compared with the group's first page. Results go to group.results (file -> status).
async function compareWiringExtras(files, infos, alignment, opts) {
  const groups = alignment.extras.filter((g) => g.size > 1);
  let docs = new Map();
  const docOf = async (i) => {
    if (!docs.has(i)) docs.set(i, await pdfjsLib.getDocument({ data: pdfBytes(files[i].buffer), disableFontFace: !opts.drawing, verbosity: 0 }).promise);
    return docs.get(i);
  };
  const closeDocs = async () => { for (const doc of docs.values()) await doc.destroy(); docs = new Map(); };
  try {
    for (let k = 0; k < groups.length; k++) {
      checkWiringCancellation();
      if (k && k % WIRING_BATCH_PAGES === 0) await closeDocs();
      const g = groups[k];
      const members = g.cells.map((p, i) => (p === null ? null : i)).filter((i) => i !== null);
      const base = members[0], sheet = infos[base].sheets[g.cells[base]];
      g.base = base;
      g.results = new Map();
      progress(`Comparing pages not in the reference: group ${k + 1} of ${groups.length}`);
      const others = members.slice(1);
      if (sheet.error) {
        for (const i of others) g.results.set(i, { status: 'First page of the group unreadable' });
      } else if (opts.drawing) {
        for (const i of others) {
          checkWiringCancellation();
          const other = infos[i].sheets[g.cells[i]];
          if (other.error) { g.results.set(i, { status: 'Page unreadable' }); continue; }
          try {
            const r = await compareDrawingPair(await docOf(base), infos[base], sheet, await docOf(i), infos[i], other, opts);
            g.results.set(i, { status: r.status, regions: r.regions });
          } catch (err) {
            if (err && err.name === 'WiringCancelled') throw err;
            g.results.set(i, { status: `Render failed: ${describeError(err)}` });
          }
          await tick();
        }
      } else {
        try {
          const width = Math.round(sheet.width * WIRING_MAX_PIXELS / Math.max(sheet.width, sheet.height));
          const height = Math.round(sheet.height * WIRING_MAX_PIXELS / Math.max(sheet.width, sheet.height));
          const original = await renderWiringPage(await docOf(base), sheet, width, height);
          for (const i of others) {
            checkWiringCancellation();
            const other = infos[i].sheets[g.cells[i]];
            if (other.error) { g.results.set(i, { status: 'Page unreadable' }); continue; }
            if (Math.abs((other.width / other.height) / (sheet.width / sheet.height) - 1) > 0.005) {
              g.results.set(i, { status: 'Page proportions differ' });
              continue;
            }
            try {
              const rendered = await renderWiringPage(await docOf(i), other, width, height);
              const boxes = wiringDifferences(original.pixels, rendered.pixels, width, height, opts.ignoreTitle);
              g.results.set(i, { status: boxes.length ? 'Differences found' : 'No visible differences detected', regions: boxes.length });
              addWiringMarks(infos[base], sheet.page, boxes, original.viewport);
              addWiringMarks(infos[i], other.page, boxes, rendered.viewport);
            } catch (err) {
              if (err && err.name === 'WiringCancelled') throw err;
              g.results.set(i, { status: `Render failed: ${describeError(err)}` });
            }
            await tick();
          }
        } catch (err) {
          if (err && err.name === 'WiringCancelled') throw err;
          for (const i of others) if (!g.results.has(i)) g.results.set(i, { status: `Render failed: ${describeError(err)}` });
        }
      }
      const done = [...g.results.values()];
      const changed = done.filter((r) => r.status === 'Differences found').length;
      const same = done.filter((r) => r.status === 'No visible differences detected').length;
      g.compare = `compared visually with ${infos[base].name} p${g.cells[base] + 1}: ${changed} with differences, ${same} with none` +
        (done.length - changed - same ? `, ${done.length - changed - same} not compared` : '');
      await tick();
    }
  } finally {
    await closeDocs();
  }
}

async function analyzeWiring(files, opts) {
  const ref = files.findIndex((file) => file.id === opts.referenceId);
  if (ref < 0) throw new Error('Choose a reference PDF.');
  const selected = wiringPageSelection(opts.pages, files[ref].pages);
  const docs = [];
  try {
    const infos = [];
    for (let i = 0; i < files.length; i++) {
      checkWiringCancellation();
      const doc = await pdfjsLib.getDocument({ data: pdfBytes(files[i].buffer), disableFontFace: !opts.drawing, verbosity: 0 }).promise;
      try {
        infos.push(await indexWiringPdf(files[i], i, doc, opts));
      } finally {
        await doc.destroy();
      }
    }
    const indexes = infos.map(wiringCandidates);
    const fixed = infos.map((info, i) => {
      if (i === ref) return [];
      return infos[ref].sheets.map((sheet) => {
        const match = wiringMatch(sheet, indexes[ref], info, indexes[i]);
        return match.sheet ? { ref: sheet.page, target: match.sheet.page, method: match.method } : null;
      }).filter(Boolean);
    });
    const bags = opts.drawing ? drawingPairingBags(infos) : infos.map((info) => info.sheets.map((sheet) => sheet.words || new Map()));
    const alignment = await buildAlignment(bags, ref, fixed, selected,
      infos.map((info) => info.sheets.map((sheet) => sheet.key || null)));
    const rows = [], paired = infos.map(() => new Set());
    for (let k = 0; k < selected.length; k++) {
      checkWiringCancellation();
      if (k % WIRING_BATCH_PAGES === 0) {
        while (docs.length) await docs.pop().destroy();
        for (const file of files) {
          checkWiringCancellation();
          docs.push(await pdfjsLib.getDocument({ data: pdfBytes(file.buffer), disableFontFace: !opts.drawing, verbosity: 0 }).promise);
        }
      }
      const pageIndex = selected[k], sheet = infos[ref].sheets[pageIndex];
      const work = [];
      for (let i = 0; i < infos.length; i++) {
        if (i === ref) continue;
        const match = wiringMatch(sheet, indexes[ref], infos[i], indexes[i]);
        const pair = alignment.targets[i].pairs.get(pageIndex);
        const other = pair ? infos[i].sheets[pair.page] : null;
        const method = !pair ? '' : pair.method === 'content similarity' ?
          `${opts.drawing ? 'drawing similarity' : 'content similarity'} ${Math.round(pair.score * 100)}%${sheet.key && other.key && sheet.key !== other.key ? ' (sheet IDs differ)' : ''}` : pair.method;
        const row = { refPage: pageIndex, key: sheet.key, refTitle: sheet.title, target: i,
          targetPage: other ? other.page : null, targetTitle: other ? other.title : '', targetKey: other ? other.key : null,
          method, outOfOrder: !!(pair && pair.outOfOrder), status: other ? '' : (match.status || 'No similar page found') };
        rows.push(row);
        if (other && other.error) row.status = 'Target page unreadable';
        else if (other) work.push({ index: i, sheet: other, row });
      }
      if (!work.length) continue;
      progress(`Comparing reference page ${pageIndex + 1} (${k + 1} of ${selected.length})`);
      if (opts.drawing) {
        for (const item of work) {
          checkWiringCancellation();
          try {
            Object.assign(item.row, await compareDrawingPair(docs[ref], infos[ref], sheet, docs[item.index], infos[item.index], item.sheet, opts));
            paired[item.index].add(item.sheet.page);
          } catch (err) {
            if (err && err.name === 'WiringCancelled') throw err;
            console.warn(`Could not compare page ${item.sheet.page + 1} of ${infos[item.index].name}.`, err);
            item.row.status = `Render failed: ${describeError(err)}`;
          }
          await tick();
        }
        continue;
      }
      try {
        const width = Math.round(sheet.width * WIRING_MAX_PIXELS / Math.max(sheet.width, sheet.height));
        const height = Math.round(sheet.height * WIRING_MAX_PIXELS / Math.max(sheet.width, sheet.height));
        const original = await renderWiringPage(docs[ref], sheet, width, height);
        for (const item of work) {
          checkWiringCancellation();
          if (Math.abs((item.sheet.width / item.sheet.height) / (sheet.width / sheet.height) - 1) > 0.005) {
            item.row.status = 'Page proportions differ';
            continue;
          }
          try {
            const other = await renderWiringPage(docs[item.index], item.sheet, width, height);
            const boxes = wiringDifferences(original.pixels, other.pixels, width, height, opts.ignoreTitle);
            item.row.status = boxes.length ? 'Differences found' : 'No visible differences detected';
            item.row.regions = boxes.length;
            item.row.diffIds = wiringDiffIds(boxes.length);
            paired[item.index].add(item.sheet.page);
            addWiringMarks(infos[ref], pageIndex, boxes, original.viewport, item.row.diffIds);
            addWiringMarks(infos[item.index], item.sheet.page, boxes, other.viewport, item.row.diffIds);
          } catch (err) {
            if (err && err.name === 'WiringCancelled') throw err;
            console.warn(`Could not compare page ${item.sheet.page + 1} of ${infos[item.index].name}.`, err);
            item.row.status = `Target render failed: ${describeError(err)}`;
          }
          await tick();
        }
      } catch (err) {
        if (err && err.name === 'WiringCancelled') throw err;
        console.warn(`Could not render reference page ${pageIndex + 1}.`, err);
        for (const item of work) item.row.status = `Reference render failed: ${describeError(err)}`;
      }
      await tick();
    }
    while (docs.length) await docs.pop().destroy();
    await compareWiringExtras(files, infos, alignment, opts);
    const allPages = selected.length === infos[ref].pages;
    const unpaired = infos.map((info, i) => i === ref || !allPages ? [] :
      info.sheets.filter((sheet) => !paired[i].has(sheet.page)).map((sheet) => sheet.page));
    checkWiringCancellation();
    return { mode: 'wiring', opts, files: infos, ref, selected, rows, unpaired, allPages, alignment, dismissed: new Set() };
  } finally {
    for (const doc of docs) await doc.destroy();
  }
}

function wiringCounts(analysis, target) {
  const rows = analysis.rows.filter((row) => row.target === target);
  const changed = rows.filter((row) => wiringRowChanged(analysis, row)).length;
  const cleared = rows.filter((row) => row.status === 'Differences found').length - changed;
  const same = rows.filter((row) => row.status === 'No visible differences detected').length;
  return { changed, same, cleared, other: rows.length - changed - cleared - same };
}

function wiringCountsText(counts) {
  return `${counts.changed} changed, ${counts.same} with no visible differences detected${counts.cleared ? `, ${counts.cleared} with all differences dismissed` : ''}, ${counts.other} not compared`;
}

function wiringDismissedCount(analysis) {
  return analysis.rows.reduce((n, row) => n + (row.diffIds ? row.diffIds.length - wiringLiveRegions(analysis, row) : 0), 0);
}

function wiringDescription(analysis) {
  if (analysis.opts.drawing) {
    const o = analysis.opts;
    return `Reference: ${analysis.files[analysis.ref].name}; ${analysis.selected.length} reference page(s). ` +
      `Engineering drawing comparison: pages are aligned automatically (scale and offset from the drawing border and line work${o.localAlign ? ', with moved views followed locally' : ''}), ` +
      `then line work is compared with a ${o.tolerance}-pixel tolerance${o.ignoreRed ? '; red stamps and watermarks are ignored' : ''}${o.ignoreTitle ? '; the bottom 8% (title block) is ignored' : ''}. ` +
      (analysis.allPages ? '' : 'Unselected reference pages were not compared. ') +
      'Words and dimensions are also compared when both pages have a text layer. Verify flagged areas against the original drawings.';
  }
  return `Reference: ${analysis.files[analysis.ref].name}; ${analysis.selected.length} reference page(s). ` +
    `Visual comparison ${analysis.opts.ignoreTitle ? 'ignores the bottom 8% (title block)' : 'includes the title block'}. ` +
    (analysis.allPages ? '' : 'Unselected reference pages were not compared. ') +
    'Only detected visible differences are boxed; verify sheet pairings and inspect the original diagrams.';
}

function renderWiringResults(analysis) {
  el('wiringSummary').textContent = wiringDescription(analysis);
  const errors = analysis.files.map((file) => {
    const failed = file.sheets.filter((sheet) => sheet.error);
    if (!failed.length) return '';
    return `<p class="error">${esc(file.name)} - could not index: ${failed.map((sheet) => `page ${sheet.page + 1} (${esc(sheet.error)})`).join(', ')}.</p>`;
  }).join('');
  const totals = analysis.files.map((file, i) => {
    if (i === analysis.ref) return '';
    const counts = wiringCounts(analysis, i);
    const extra = analysis.allPages ? `; ${analysis.unpaired[i].length} target page(s) not successfully paired` : '; unselected reference pages were not compared';
    return `<p><strong>${esc(file.name)}</strong>: ${wiringCountsText(counts)}${extra}.</p>`;
  }).join('');
  const details = (row) => !analysis.opts.drawing ? '' :
    `${row.registration ? `<div class="muted small">${esc(drawingRegistrationText(row.registration))}</div>` : ''}${row.textDiff ? `<div class="muted small">${esc(drawingTextSummary(row.textDiff))}</div>` : ''}`;
  const rows = analysis.rows.map((row) => `<tr data-ref-page="${row.refPage}"><td><button class="btn secondary small" data-view-page="${row.refPage}">View</button></td><td>${row.refPage + 1}</td><td>${esc(row.key || 'No ID')}</td><td>${esc(row.refTitle || '-')}</td><td>${esc(analysis.files[row.target].name)}</td><td>${row.targetPage === null ? '-' : row.targetPage + 1}</td><td>${esc(row.targetTitle || '-')}</td><td>${esc(row.method || '-')}${row.outOfOrder ? ' <span class="badge-warn">out of order</span>' : ''}</td><td>${esc(wiringRowStatus(analysis, row))}${details(row)}</td></tr>`).join('');
  const unpaired = analysis.allPages ? analysis.files.map((file, i) => {
    if (i === analysis.ref || !analysis.unpaired[i].length) return '';
    return `<p class="muted">${esc(file.name)} - target pages not successfully paired: ${analysis.unpaired[i].map((p) => p + 1).join(', ')}.</p>`;
  }).join('') : '';
  el('wiringTable').innerHTML = `${errors}${totals}${unpaired}<table><thead><tr><th></th><th>Reference page</th><th>Sheet ID</th><th>Reference title</th><th>Compared file</th><th>Compared page</th><th>Compared title</th><th>Pairing</th><th>Result</th></tr></thead><tbody>${rows}</tbody></table>`;
}

const wiringViewer = { analysis: null, files: [], docs: new Map(), stops: [], index: -1, refPage: null, token: 0, panels: [] };

function resetWiringViewer() {
  wiringViewer.token++;
  for (const loading of wiringViewer.docs.values()) loading.then((doc) => doc.destroy()).catch(() => {});
  Object.assign(wiringViewer, { analysis: null, files: [], docs: new Map(), stops: [], index: -1, refPage: null, panels: [] });
  const grid = el('viewerGrid');
  if (grid) grid.innerHTML = '';
  if (el('viewerPos')) el('viewerPos').textContent = '';
  if (el('viewerRegions')) el('viewerRegions').innerHTML = '';
}

function wiringViewerStops(analysis) {
  return [...new Set(analysis.rows.filter((row) => wiringRowChanged(analysis, row)).map((row) => row.refPage))].sort((a, b) => a - b);
}

function startWiringViewer(analysis, files) {
  resetWiringViewer();
  wiringViewer.analysis = analysis;
  wiringViewer.files = files;
  wiringViewer.stops = wiringViewerStops(analysis);
  if (wiringViewer.stops.length) showWiringStop(0);
  else {
    updateViewerControls();
    el('viewerGrid').innerHTML = '<p class="muted">No differences were detected, so there is nothing to step through. Use View in the table to inspect any sheet.</p>';
  }
}

function viewerDoc(fileIndex) {
  if (!wiringViewer.docs.has(fileIndex)) {
    const file = wiringViewer.files[fileIndex];
    wiringViewer.docs.set(fileIndex, pdfjsLib.getDocument({ data: pdfBytes(file.buffer), disableFontFace: !wiringViewer.analysis.opts.drawing, verbosity: 0 }).promise);
  }
  return wiringViewer.docs.get(fileIndex);
}

function updateViewerControls() {
  const { stops, index, refPage } = wiringViewer;
  const total = stops.length;
  el('viewerPrev').disabled = !total || (index === -1 ? !stops.some((p) => p < refPage) : index <= 0);
  el('viewerNext').disabled = !total || (index === -1 ? !stops.some((p) => p > refPage) : index >= total - 1);
  const where = refPage === null ? '' : ` - reference page ${refPage + 1}`;
  const dismissed = wiringViewer.analysis ? wiringDismissedCount(wiringViewer.analysis) : 0;
  const none = dismissed ? `No differences remaining (${dismissed} dismissed)` : 'No differences found';
  el('viewerPos').textContent = (!total ? `${none}${where}` :
    index === -1 ? `Viewing a sheet outside the difference list${where} (${total} difference page(s))` :
    `Difference ${index + 1} of ${total}${where}`) + (total && dismissed ? ` - ${dismissed} region(s) dismissed` : '');
  el('viewerRestoreAll').disabled = !dismissed;
  el('wiringTable').querySelectorAll('tr[data-ref-page]').forEach((tr) => tr.classList.toggle('viewerCurrent', Number(tr.dataset.refPage) === refPage));
}

function stepWiringViewer(direction) {
  const { stops, index, refPage } = wiringViewer;
  if (!stops.length) return;
  let next;
  if (index === -1) next = direction > 0 ? stops.findIndex((p) => p > refPage) : stops.map((p) => p < refPage).lastIndexOf(true);
  else next = index + direction;
  if (next >= 0 && next < stops.length) showWiringStop(next);
}

function showWiringStop(index) {
  wiringViewer.index = index;
  return showWiringPage(wiringViewer.stops[index], true);
}

async function showWiringPage(refPage, fromStop) {
  const { analysis } = wiringViewer;
  if (!analysis) return;
  if (!fromStop) wiringViewer.index = wiringViewer.stops.indexOf(refPage);
  wiringViewer.refPage = refPage;
  const token = ++wiringViewer.token;
  wiringViewer.panels = [];
  updateViewerControls();
  renderWiringRegionList();
  const refInfo = analysis.files[analysis.ref], refSheet = refInfo.sheets[refPage];
  const refName = refSheet && refSheet.key ? `Sheet ${refSheet.key}${refSheet.title ? ' - ' + refSheet.title : ''}` : analysis.opts && analysis.opts.drawing ? 'Reference drawing' : 'No sheet ID';
  const panels = [{ file: analysis.ref, page: refPage, label: `Reference - page ${refPage + 1}`,
    note: () => `${refName}; ${wiringLiveMarks(analysis, refInfo, refPage).length} difference region(s) shown` }];
  for (const row of analysis.rows.filter((r) => r.refPage === refPage)) {
    panels.push({ file: row.target, page: row.targetPage, label: row.targetPage === null ? 'not paired' : `page ${row.targetPage + 1}`,
      note: () => `${row.outOfOrder ? 'OUT OF ORDER - ' : ''}${wiringRowStatus(analysis, row)}${row.method ? ' - paired by ' + row.method : ''}` });
    if (row.overlay) {
      panels.push({ file: row.target, page: row.targetPage, overlay: row.overlay, label: `overlay on reference page ${refPage + 1}`,
        note: () => `Red = only in reference; green = only in this file; grey = unchanged; amber = same content, formatting differs (not flagged). ${drawingRegistrationText(row.registration)}. ${drawingTextSummary(row.textDiff, 12)}` });
    }
  }
  const grid = el('viewerGrid');
  grid.innerHTML = panels.map((p, i) => `<div class="viewerPanel" data-file="${p.file}" data-page="${p.page === null ? '' : p.page}"><h4>${esc(analysis.files[p.file].name)} <span>${esc(p.label)}</span></h4><p class="note" data-note="${i}">${esc(p.note())}</p><div class="viewerSlot" data-slot="${i}">${p.page === null ? '<p class="note">No paired page to display.</p>' : '<p class="note">Rendering...</p>'}</div></div>`).join('');
  const zoom = Number(el('viewerZoom').value) || 1;
  const fit = Math.max(400, Math.round(grid.clientWidth / Math.min(panels.length, 2) * (window.devicePixelRatio || 1)));
  const width = Math.min(4800, Math.min(1400, fit) * zoom);
  const show = (p, i, canvas, boxes) => {
    const slot = grid.querySelector(`[data-slot="${i}"]`);
    const base = document.createElement('canvas');
    base.width = canvas.width;
    base.height = canvas.height;
    base.getContext('2d').drawImage(canvas, 0, 0);
    const rec = { canvas, base, boxes, overlay: !!p.overlay, note: p.note, noteEl: grid.querySelector(`[data-note="${i}"]`) };
    wiringViewer.panels.push(rec);
    drawViewerPanel(rec);
    canvas.style.width = `${zoom * 100}%`;
    slot.replaceChildren(canvas);
    const first = boxes.find((b) => !wiringIsDismissed(analysis, b.id));
    if (zoom > 1 && first) {
      const ratio = canvas.clientWidth / canvas.width;
      slot.scrollLeft = (first.x + first.w / 2) * ratio - slot.clientWidth / 2;
      slot.scrollTop = (first.y + first.h / 2) * ratio - slot.clientHeight / 2;
    }
  };
  await Promise.all(panels.map(async (p, i) => {
    if (p.page === null) return;
    const slot = grid.querySelector(`[data-slot="${i}"]`);
    if (p.overlay) {
      try {
        const bitmap = await createImageBitmap(p.overlay.blob);
        if (token !== wiringViewer.token) return;
        const canvas = document.createElement('canvas');
        const scale = width / p.overlay.width;
        canvas.width = Math.round(p.overlay.width * scale);
        canvas.height = Math.round(p.overlay.height * scale);
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        const ids = p.overlay.ids || [];
        show(p, i, canvas, p.overlay.boxes.map((b, k) => ({ id: ids[k] == null ? null : ids[k], x: b.x * scale, y: b.y * scale, w: b.w * scale, h: b.h * scale })));
      } catch (err) {
        if (token === wiringViewer.token) slot.innerHTML = `<p class="error note">Could not show the overlay: ${esc(describeError(err))}</p>`;
      }
      return;
    }
    try {
      const doc = await viewerDoc(p.file);
      if (token !== wiringViewer.token) return;
      const page = await doc.getPage(p.page + 1);
      try {
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: width / base.width });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: 'rgb(255,255,255)' }).promise;
        if (token !== wiringViewer.token) return;
        show(p, i, canvas, (analysis.files[p.file].marks.get(p.page) || []).map((m) => {
          const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([m.x, m.y, m.x + m.w, m.y + m.h]);
          return { id: m.id, x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
        }));
      } finally {
        page.cleanup();
      }
    } catch (err) {
      if (token === wiringViewer.token) slot.innerHTML = `<p class="error note">Could not render: ${esc(describeError(err))}</p>`;
    }
  }));
}

// Redraws a viewer panel from its clean render: live regions are outlined and numbered, dismissed ones are left out
// (and on overlays their red/green pixels are turned grey).
function drawViewerPanel(rec) {
  const { analysis } = wiringViewer;
  const { canvas } = rec;
  const context = canvas.getContext('2d');
  context.drawImage(rec.base, 0, 0);
  const line = Math.max(2, canvas.width / 400), font = Math.round(Math.max(10, canvas.width / 120));
  let live = 0;
  for (const b of rec.boxes) {
    if (wiringIsDismissed(analysis, b.id)) {
      if (rec.overlay) wiringGreyOut(context, b);
      continue;
    }
    live++;
    if (!rec.overlay) {
      context.fillStyle = 'rgba(130, 80, 223, 0.15)';
      context.fillRect(b.x, b.y, b.w, b.h);
    }
    context.lineWidth = line;
    context.strokeStyle = 'rgb(130, 80, 223)';
    context.strokeRect(b.x, b.y, b.w, b.h);
    const n = wiringViewer.numbers && wiringViewer.numbers.get(b.id);
    if (n) {
      context.font = `bold ${font}px sans-serif`;
      const text = String(n), tw = context.measureText(text).width + font * 0.5, th = font * 1.25;
      const tx = Math.max(0, Math.min(canvas.width - tw, b.x)), ty = b.y - th >= 0 ? b.y - th : b.y;
      context.fillStyle = 'rgb(130, 80, 223)';
      context.fillRect(tx, ty, tw, th);
      context.fillStyle = '#fff';
      context.textBaseline = 'middle';
      context.fillText(text, tx + font * 0.25, ty + th / 2);
    }
  }
  canvas.dataset.marks = String(live);
  if (rec.noteEl && rec.note) rec.noteEl.textContent = rec.note();
}

function wiringGreyOut(context, b) {
  const x = Math.max(0, Math.floor(b.x)), y = Math.max(0, Math.floor(b.y));
  const w = Math.min(context.canvas.width - x, Math.ceil(b.w) + 1), h = Math.min(context.canvas.height - y, Math.ceil(b.h) + 1);
  if (w <= 0 || h <= 0) return;
  const image = context.getImageData(x, y, w, h), d = image.data;
  for (let p = 0; p < d.length; p += 4) {
    if (Math.max(d[p], d[p + 1], d[p + 2]) - Math.min(d[p], d[p + 1], d[p + 2]) > 40) { d[p] = d[p + 1] = d[p + 2] = 170; }
  }
  context.putImageData(image, x, y);
}

// Lists the difference regions on the current reference sheet so they can be dismissed or restored.
function renderWiringRegionList() {
  const box = el('viewerRegions');
  const { analysis, refPage } = wiringViewer;
  wiringViewer.numbers = new Map();
  if (!box) return;
  if (!analysis || refPage === null) { box.innerHTML = ''; return; }
  let n = 0;
  const groups = analysis.rows.filter((row) => row.refPage === refPage && row.diffIds && row.diffIds.length).map((row) => {
    const chips = row.diffIds.map((id) => {
      wiringViewer.numbers.set(id, ++n);
      const off = wiringIsDismissed(analysis, id);
      return `<label class="regionChip${off ? ' dismissed' : ''}" title="${off ? 'Dismissed - tick to restore' : 'Untick to dismiss this difference'}"><input type="checkbox" data-diff-id="${id}"${off ? '' : ' checked'}> ${n}</label>`;
    }).join('');
    return `<div class="regionGroup"><span class="muted">vs ${esc(analysis.files[row.target].name)} p${row.targetPage + 1}:</span> ${chips}</div>`;
  });
  if (!n) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="regionHead"><strong>Differences on this sheet</strong> <span class="muted">- untick a number, or click its purple box on any page, to dismiss a difference that doesn't matter; tick it again to restore.</span>
    <button class="btn secondary small" data-sheet-action="dismiss">Dismiss all on this sheet</button>
    <button class="btn secondary small" data-sheet-action="restore">Restore this sheet</button></div>${groups.join('')}`;
}

function setWiringDismissed(ids, dismiss) {
  const { analysis } = wiringViewer;
  if (!analysis || !analysis.dismissed) return;
  for (const id of ids) if (id != null) { if (dismiss) analysis.dismissed.add(id); else analysis.dismissed.delete(id); }
  wiringViewer.stops = wiringViewerStops(analysis);
  wiringViewer.index = wiringViewer.stops.indexOf(wiringViewer.refPage);
  renderWiringResults(analysis);
  renderWiringRegionList();
  for (const rec of wiringViewer.panels) drawViewerPanel(rec);
  updateViewerControls();
  if (!el('mergedLink').hidden) {
    el('mergedLink').hidden = true;
    el('mergeStatus').textContent = 'Dismissed differences changed - create the merged PDF again to reflect them.';
  }
}

function wiringSheetIds() {
  const { analysis, refPage } = wiringViewer;
  return analysis.rows.filter((row) => row.refPage === refPage && row.diffIds).flatMap((row) => row.diffIds);
}

// Returns the live difference region under a click on a viewer canvas (the smallest one if several overlap).
function wiringHitBox(event) {
  const canvas = event.target.closest('canvas');
  const rec = canvas && wiringViewer.panels.find((r) => r.canvas === canvas);
  if (!rec) return null;
  const rect = canvas.getBoundingClientRect();
  const x = (event.clientX - rect.left) * canvas.width / rect.width, y = (event.clientY - rect.top) * canvas.height / rect.height;
  const pad = Math.max(3, canvas.width / 300);
  const hits = rec.boxes.filter((b) => b.id != null && !wiringIsDismissed(wiringViewer.analysis, b.id) &&
    x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad);
  hits.sort((a, b) => a.w * a.h - b.w * b.h);
  return hits[0] || null;
}

function initWiringViewer() {
  el('viewerNext').addEventListener('click', () => stepWiringViewer(1));
  el('viewerPrev').addEventListener('click', () => stepWiringViewer(-1));
  el('viewerZoom').addEventListener('change', () => {
    if (wiringViewer.analysis && wiringViewer.refPage !== null) showWiringPage(wiringViewer.refPage, wiringViewer.index !== -1);
  });
  el('viewerRestoreAll').addEventListener('click', () => {
    if (wiringViewer.analysis) setWiringDismissed([...wiringViewer.analysis.dismissed], false);
  });
  el('viewerRegions').addEventListener('change', (event) => {
    const input = event.target.closest('[data-diff-id]');
    if (input) setWiringDismissed([Number(input.dataset.diffId)], !input.checked);
  });
  el('viewerRegions').addEventListener('click', (event) => {
    const button = event.target.closest('[data-sheet-action]');
    if (button) setWiringDismissed(wiringSheetIds(), button.dataset.sheetAction === 'dismiss');
  });
  el('viewerGrid').addEventListener('click', (event) => {
    const hit = wiringHitBox(event);
    if (!hit) return;
    event.target.style.cursor = '';
    event.target.title = '';
    setWiringDismissed([hit.id], true);
  });
  el('viewerGrid').addEventListener('mousemove', (event) => {
    const canvas = event.target.closest('canvas');
    if (!canvas) return;
    const hit = wiringHitBox(event);
    canvas.style.cursor = hit ? 'pointer' : '';
    canvas.title = hit ? `Difference ${wiringViewer.numbers.get(hit.id) || ''} - click to dismiss` : '';
  });
  el('wiringTable').addEventListener('click', (event) => {
    const button = event.target.closest('[data-view-page]');
    if (!button) return;
    showWiringPage(Number(button.dataset.viewPage), false);
    el('viewerGrid').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.addEventListener('keydown', (event) => {
    if (!wiringViewer.analysis || el('wiringResults').hidden || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.closest('input:not([type="checkbox"]), select, textarea')) return;
    const key = event.key.toLowerCase();
    if (key === 'n') { event.preventDefault(); stepWiringViewer(1); }
    else if (key === 'p') { event.preventDefault(); stepWiringViewer(-1); }
  });
}

function writeWiringSummary(out, fonts, analysis, excluded) {
  const { rgb } = PDFLib;
  const W = 612, H = 792, M = 50;
  let page, y;
  const write = (text, size = 9, bold = false, indent = 0) => {
    const font = bold ? fonts.bold : fonts.regular;
    for (const line of wrapText(font, winAnsi(text), size, W - 2 * M - indent)) {
      if (!page || y - size < M) { page = out.addPage([W, H]); y = H - M; }
      page.drawText(line, { x: M + indent, y: y - size, size, font, color: rgb(0.1, 0.1, 0.1) });
      y -= size * 1.35;
    }
    y -= 3;
  };
  const drawing = analysis.opts.drawing;
  write(drawing ? 'Engineering drawing comparison report' : 'Wiring diagram comparison report', 18, true);
  write(`Generated ${new Date().toLocaleString()}`);
  write(wiringDescription(analysis), 10);
  write('Purple outlines indicate approximate areas of visible differences on both pages. Reference outlines combine differences against all other files. Pages not compared or only partly compared are labeled.', 10);
  if (drawing) write('Overlay pages at the end show each compared page aligned onto its reference page: red = only in the reference, green = only in the compared file, grey = unchanged, amber = same content with different formatting (font, spacing, line weight or small position change), which is not flagged.', 10);
  else write('Visual comparison does not interpret electrical connectivity. Small changes may be missed; formatting or repositioning may cause false differences.', 10);
  if (drawing) write('Visual comparison does not interpret dimensions or tolerances. Font, line-weight and hatching changes are reported as differences; very small changes can be missed.', 10);
  for (const item of excluded) write(`Not merged: ${item}`);
  const dismissed = wiringDismissedCount(analysis);
  if (dismissed) write(`${dismissed} difference region(s) were dismissed in the difference viewer as not significant; they are not outlined or counted in this report.`, 10);
  for (const file of analysis.files) {
    const failed = file.sheets.filter((sheet) => sheet.error);
    if (failed.length) write(`${file.name} - could not index: ${failed.map((sheet) => `page ${sheet.page + 1} (${sheet.error})`).join(', ')}.`);
  }
  for (let i = 0; i < analysis.files.length; i++) {
    if (i === analysis.ref) continue;
    const counts = wiringCounts(analysis, i);
    write(`${analysis.files[i].name}: ${wiringCountsText(counts)}.`, 11, true);
    if (analysis.allPages && analysis.unpaired[i].length) write(`Target pages not successfully paired: ${analysis.unpaired[i].map((p) => p + 1).join(', ')}.`, 9, false, 12);
    for (const row of analysis.rows.filter((r) => r.target === i)) {
      const target = row.targetPage === null ? '-' : String(row.targetPage + 1);
      write(`Reference p${row.refPage + 1} (${row.key || 'no ID'}) / target p${target}: ${wiringRowStatus(analysis, row)}${row.method ? `; ${row.method}` : ''}${row.outOfOrder ? '; OUT OF ORDER' : ''}.`, 9, false, 12);
      if (row.refTitle || row.targetTitle) write(`Titles: ${row.refTitle || '-'} / ${row.targetTitle || '-'}.`, 9, false, 24);
      if (row.registration) write(`Alignment: ${drawingRegistrationText(row.registration)}.`, 9, false, 24);
      if (row.textDiff) write(drawingTextSummary(row.textDiff, 80), 9, false, 24);
    }
  }
}

function drawWiringOverlays(page, info, pageIndex, fonts, analysis, label = true) {
  const { rgb } = PDFLib;
  const box = page.getMediaBox();
  if (label) drawPageLabel(page, box, winAnsi(`${info.name} - page ${pageIndex + 1} of ${info.pages}${wiringPageState(info, pageIndex, analysis)}`), fonts);
  for (const rect of wiringLiveMarks(analysis, info, pageIndex)) {
    page.drawRectangle({ x: rect.x, y: rect.y, width: rect.w, height: rect.h,
      borderColor: rgb(0.5, 0.2, 0.85), borderWidth: 1.2, borderOpacity: 0.95 });
  }
}

function wiringPageState(info, pageIndex, analysis) {
  const ok = (status) => status === 'Differences found' || status === 'No visible differences detected';
  const extra = (analysis.alignment && analysis.alignment.extras || []).find((g) => g.results && g.cells[info.index] === pageIndex);
  if (extra) return [...extra.results].some(([i, r]) => ok(r.status) && (i === info.index || extra.base === info.index)) ? ' - NOT IN REFERENCE' : ' - NOT IN REFERENCE, NOT COMPARED';
  const successful = info.index === analysis.ref ? analysis.rows.filter((row) => row.refPage === pageIndex && ok(row.status)).length :
    (analysis.rows.some((row) => row.target === info.index && row.targetPage === pageIndex && ok(row.status)) ? 1 : 0);
  return successful === 0 ? ' - NOT COMPARED' :
    (info.index === analysis.ref && successful < analysis.files.length - 1 ? ' - PARTLY COMPARED' : '');
}

function wiringCellInfo(analysis) {
  const info = (i, group) => {
    const file = analysis.files[i], p = group.cells[i];
    if (p === null) return { line1: file.name + (i === analysis.ref ? ' (reference)' : ''),
      line2: group.ref === null ? (i === analysis.ref ? 'Not in the reference' : 'No similar page in this file') : 'No matching sheet found',
      empty: group.ref === null ? (i === analysis.ref ? 'Not in reference' : 'No similar page') : 'No matching sheet' };
    const sheet = file.sheets[p] || {};
    const id = sheet.key ? `${sheet.key}${sheet.title ? ' - ' + sheet.title : ''}` : 'no sheet ID';
    const page = `page ${p + 1} of ${file.pages}`;
    if (i === analysis.ref) {
      const regions = wiringLiveMarks(analysis, file, p).length;
      return { line1: `${file.name} (reference) - ${page}`, line2: `${id}; ${regions} difference region(s)${wiringPageState(file, p, analysis)}` };
    }
    if (group.ref === null) {
      if (!group.results) return { line1: `${file.name} - ${page}`, line2: `${id}; not in reference; no similar page in another file` };
      if (i === group.base) return { line1: `${file.name} - ${page}`, line2: `${id}; not in reference; base page for this sheet; ${(file.marks.get(p) || []).length} difference region(s)` };
      const r = group.results.get(i) || { status: 'Not compared' };
      return { line1: `${file.name} - ${page}`, line2: `${id}; not in reference; ${r.status}${r.regions ? ` (${r.regions} region(s))` : ''} vs ${analysis.files[group.base].name}` };
    }
    const row = analysis.rows.find((r) => r.refPage === group.ref && r.target === i);
    if (!row) return { line1: `${file.name} - ${page}`, line2: id };
    return { line1: `${file.name} - ${page}`, outOfOrder: row.outOfOrder,
      line2: `${row.outOfOrder ? 'OUT OF ORDER - ' : ''}${wiringRowStatus(analysis, row)}; paired by ${row.method}; ${id}` };
  };
  info.refLabel = (r) => {
    const sheet = analysis.files[analysis.ref].sheets[r];
    return sheet && sheet.key ? `sheet ${sheet.key}${sheet.title ? ' (' + sheet.title + ')' : ''}` : '';
  };
  return info;
}
