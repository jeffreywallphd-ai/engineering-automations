# PDF Compare

A browser tool that compares 2 to 8 PDF revisions and shows what changed: text and embedded images, wiring diagrams, or engineering drawings. It can also build a merged PDF report with matching pages lined up and differences highlighted.

Everything runs in the browser page. PDFs are never uploaded, and a comparison makes no network requests.

## Run it
Double-click `PDF_Compare_Tool.html`. No install, server, or internet connection is needed. Keep the `lib` folder and the `.js` files next to the HTML file, because the page loads them from there.

To serve it instead, run this from the `pdf-compare` folder:
```
python -m http.server 8000
```
Then open http://localhost:8000/PDF_Compare_Tool.html.

### What you need
| Task | Needs |
|---|---|
| Use the tool | A current desktop browser (Chrome, Edge, or Firefox). Nothing else. |
| Serve it locally (optional) | Python 3, or any static file server. |

## How to use it
1. **Load PDFs.** Drag 2 to 8 PDFs onto the page, or click *choose files*. Remove any file with its button before comparing. Unreadable or password-protected files are reported and not added.
2. **Pick a mode and options**, then click **Compare**. Wiring and drawing comparisons can be cancelled while they run.
3. **Review the results**, then click **Download merged PDF** if you want a report.

## Comparison modes

### Text and embedded images
For documents with a text layer (specs, procedures, reports). The first PDF you load is the reference.
- Compares each file's text word by word and gives a similarity score for every pair: 2 × matching words / (words in A + words in B).
- **Side-by-side text** shows any two files together. Text only in one file is red, and text shared by some but not all files is orange.
- **Similar images** groups embedded images that match across files, exactly or visually. *Image matching* can be Strict, Balanced (default), or Loose.
- Options:
  - **Case-sensitive text** (off by default).
  - **Ignore formatting-only text differences** (on by default): treats curly vs straight quotes, dash and ligature variants, spacing around punctuation, bullets, words hyphenated across a line break, and moved passages as unchanged.

### Wiring diagrams (visual)
For schematics and wiring sheets. You choose the reference PDF and, optionally, which of its pages to compare (for example `1-10, 15`).
- Sheets are paired by the diagram ID in the title block, then by title, then by how similar the page content looks.
- Each pair of pages is rendered and compared by appearance (lines, symbols, text, and images). Areas that differ get purple boxes.
- **Ignore bottom 8% of each page** skips the title block. It is on by default in this mode.
- Pages that can't be paired are listed as unpaired, not as unchanged.

### Engineering drawings (visual, auto-aligned)
For mechanical drawings where a new revision may have a different page size, margins, scale, or rotation. You choose the reference PDF and, optionally, its pages.
- Each page is aligned to the reference automatically, using the drawing border and then the line work.
- Line work only in the reference is **red**, line work only in the compared drawing is **green**, unchanged content is **grey**, and content that differs only in formatting is **amber** (shown but not flagged). Changed areas get purple boxes.
- When both pages have a text layer, words and dimension values found on only one page are listed.
- Options:
  - **Line tolerance**: Tight (2 px), Normal (3 px, default), or Loose (5 px, ignores line weight and font differences).
  - **Ignore red stamps and watermarks** such as SUPERSEDED (on by default).
  - **Follow views that moved on the sheet** (on by default).
  - **Ignore formatting-only differences** (on by default).
  - **Ignore bottom 8% of each page** (off by default in this mode, because title blocks and revision tables usually carry the changes).

## Difference viewer (wiring and drawing modes)
- Shows the reference page next to its paired page from every other PDF, with the differences boxed.
- **Next difference** / **Previous difference** (keys **N** and **P**) jump to the next reference sheet with differences, and every PDF moves to its paired page.
- Zoom to Fit, 200%, or 300%. When zoomed, each panel scrolls to its first box.
- Use **View** in the table below the viewer to open any sheet.
- **Dismiss a difference** you don't care about by clicking its purple box or unchecking its number in the list. It is removed from the counts, the navigation, and the merged PDF. You can restore one region, all regions on the sheet, or everything (**Restore all dismissed**). Dismissals are cleared when you run a new comparison.

## Page matching
- Every other PDF's pages are matched to the most similar reference page, so inserted, removed, and reordered pages are found and out-of-order pages are reported.
- Pages with no match in the reference are grouped with similar pages from the other PDFs where possible.
- Matching is best effort. Repeated or nearly blank pages can be paired wrongly, so check the page-order table.

## Merged PDF
Click **Download merged PDF** after a comparison. The report starts with a summary and a page-order table. There are two layouts:
- **Side by side**: one sheet per reference page, with the matching page of every other PDF beside it. Out-of-order pages get a red frame, and unmatched pages come after the reference pages.
- **Sequential**: each PDF in full, one after another, with page labels and markings.

Markings depend on the mode: the red, orange, and green text and image colours; purple wiring boxes; or, for engineering drawings, an aligned overlay page per compared drawing at the end. Dismissed regions are left out, and the report says how many there were. If you dismiss or restore regions after building the report, build it again to get the updated version.

PDFs that are encrypted but readable are compared, but they are left out of the merged PDF and listed as excluded.

The merged PDF can contain content from every source file. Treat it as being as sensitive as the most sensitive input.

## Limitations
- **No OCR.** Scanned pages have no text layer. Text mode compares only their embedded images, and the visual modes compare how they look.
- **Visual, not engineering, checks.** Wiring mode does not interpret electrical connectivity or say whether a circuit is safe or equivalent. Drawing mode does not interpret dimensions, tolerances, GD&T, or design intent.
- **Boxes are approximate.** Small changes can be missed. Font, line weight, hatching, repositioning, and rendering differences can cause false alarms.
- **Very long texts** fall back to an approximate word match when two files differ too much for an exact diff.
- Image masks are not matched.

Always check important findings against the original PDFs.

## Privacy and security
- Files are read and processed only in the browser. No content, file names, or results are sent anywhere, and there is no analytics or telemetry.
- The libraries are bundled in `lib`, not loaded from the internet.
- Text from PDFs is shown as plain text, never run as HTML or script. PDF JavaScript, embedded files, and links in the PDFs are not run or followed.

## Sample files
The folder includes PDFs for trying the visual modes:
| Files | Try with |
|---|---|
| `2026 Robot Electrical Wiring REV5C.pdf`, `REV13C.pdf`, `REV14C.pdf` | Wiring diagrams |
| `Connector_Example.pdf`, `Connector_Example_REVB.pdf` | Engineering drawings |

## Files
| File | Purpose |
|---|---|
| `PDF_Compare_Tool.html` | The app: page layout, file loading, text and image comparison, results, and merged PDF |
| `align.js` | Page matching: pairs pages with the reference by content and finds out-of-order and unmatched pages |
| `wiring.js` | Wiring diagram mode: sheet pairing, rendering, visual diff, and the difference viewer |
| `drawing.js` | Engineering drawing mode: page alignment, line-work comparison, and the colour overlay (used by `wiring.js`) |
| `lib/pdf.min.js`, `lib/pdf.worker.min.js` | [pdf.js](https://mozilla.github.io/pdf.js/) 3.11.174, reads and renders PDFs |
| `lib/pdf-lib.min.js` | [pdf-lib](https://pdf-lib.js.org/), builds the merged PDF |
| `lib/diff.min.js` | [jsdiff](https://github.com/kpdecker/jsdiff), word-by-word diff |
| `REQUIREMENTS.md` | Full requirements and acceptance criteria |
