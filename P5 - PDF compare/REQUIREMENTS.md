# PDF Comparison Tool Requirements

## 1. Purpose

The application compares multiple PDF revisions and helps users identify text, image, wiring-diagram, and engineering-drawing differences. It presents comparison results in the browser and can generate a merged PDF report with pages aligned and differences highlighted.

## 2. Users and operating environment

- The application must run as a browser-based HTML application without requiring a server.
- PDF files must be processed locally in the browser. The application must not upload PDF content or make network requests to perform a comparison.
- The application must support dragging and dropping files as well as selecting files through the file picker.
- The application must accept a minimum of two and a maximum of eight PDFs per comparison.
- Users must be able to remove a loaded PDF before comparing.
- Invalid or unreadable files must be reported to the user. Password-protected PDFs that cannot be read must be rejected.

## 3. Comparison modes

The user must be able to select one of three modes before starting a comparison.

### 3.1 Text and embedded images

- Compare text from each PDF's text layer, word by word.
- Use case-insensitive comparison by default, with an option for case-sensitive comparison.
- Report a text similarity score for each file.
- Support an option to ignore formatting-only text differences, including common quote, dash, ligature, punctuation-spacing, bullet, and line-break hyphenation variants, and passages that have moved in reading order.
- Identify exact and visually similar embedded images across different PDFs, and report image matches.
- Provide side-by-side text comparison for a selected pair of PDFs.
- Highlight text that is unique to a file and indicate text shared by some, but not all, files.
- Scanned pages without a text layer must not be presented as OCR-compared; OCR is outside the application scope.

### 3.2 Wiring diagrams

- Let the user choose a reference PDF and optionally specify the reference pages to compare.
- Pair sheets using diagram IDs in title blocks and titles where available. When IDs are unavailable or insufficient, use page content similarity to find likely matches.
- Compare rendered page appearance, including vector lines, symbols, text, and images.
- Highlight approximate difference regions in purple on the reference and paired pages.
- Report pages that cannot be paired or compared; do not describe an unpaired page as unchanged.
- Support an option to ignore the bottom eight percent of each page, where title blocks commonly appear.
- Do not claim to interpret electrical connectivity or determine whether a circuit is safe or equivalent.

### 3.3 Engineering drawings

- Let the user choose a reference PDF and optionally specify the reference pages to compare.
- Automatically align pages despite differences in page size, margins, scale, and rotation, using drawing borders and line work.
- When enabled, locally align views that have moved on the sheet.
- Compare line work using a selectable tolerance: tight, normal, or loose.
- Show line work unique to the reference in red, line work unique to the compared drawing in green, unchanged content in grey, and formatting-only differences in amber.
- Support options to ignore red stamps and watermarks, ignore the bottom eight percent of the page, follow moved views, and ignore formatting-only differences.
- When both PDFs have text layers, report words or dimension values present on only one page.
- Treat matching text or line work with minor presentation differences as formatting-only when the ignore-formatting option is enabled.
- Do not claim to interpret engineering intent, dimensions, tolerances, or geometric dimensioning and tolerancing (GD&T).

## 4. Page matching and order

- In text-and-image mode, use the first loaded PDF as the reference.
- In wiring and engineering-drawing modes, use the PDF selected by the user as the reference.
- Match each other PDF's pages to the most similar reference page, so reordered, inserted, and removed pages can be identified.
- Report out-of-order matches.
- Detect pages without a reference match and group similar pages from the other PDFs together where possible, including when those pages do not appear in the reference.
- Make clear when pages were not selected, could not be compared, or were only partly compared.
- Treat automated page pairing as a best-effort result; repeated or sparse pages may be paired incorrectly.

## 5. Difference viewer

- In wiring and engineering-drawing modes, show the reference page and its paired pages together, with difference regions highlighted.
- Provide previous/next navigation through reference pages that have active differences. Navigation must move each PDF to its corresponding paired page.
- Provide a table action to open a specific comparison sheet.
- Support fit, 200%, and 300% zoom, and scroll zoomed panels to a difference region where practical.
- Support keyboard shortcuts: **N** for next difference and **P** for previous difference.
- Let users dismiss an individual difference by clicking its purple region on a page or unchecking its numbered entry in the difference list.
- Keep each region's dismissal consistent across the reference page, compared page, and overlay for that comparison.
- Let users restore an individual dismissed region, restore all regions on the current sheet, or restore all dismissed regions.
- Remove dismissed regions from the visible difference marks, active-difference counts, and next/previous navigation.
- Clearly show when all differences on a sheet have been dismissed.
- Dismissals apply to the current comparison and must be cleared when a new comparison is run.

## 6. Merged PDF report

- Let the user download a merged PDF after a comparison completes.
- Include a summary and page-order/comparison information in the report.
- Support two layouts:
  - **Side by side:** one output sheet per reference page, showing the reference and the corresponding page from each compared PDF.
  - **Sequential:** include each loaded PDF in sequence, with page labels and comparison markings.
- In side-by-side mode, group pages without a reference match after the reference-page comparisons and show similar unmatched pages together where possible.
- Label source file names and page numbers. Mark out-of-order, unpaired, unselected, or partly compared pages as applicable.
- In standard mode, highlight text and image matches/differences using the documented legend.
- In wiring mode, show approximate purple difference outlines.
- In engineering-drawing mode, include aligned overlay pages that distinguish reference-only, compared-only, unchanged, formatting-only, and active difference regions.
- Omit dismissed difference outlines from merged output and report how many regions were dismissed.
- If dismissals change after a merged PDF has been created, require the user to build the merged PDF again before downloading the updated result.
- PDFs that can be read but cannot be safely included in the merged output must be reported as excluded.

## 7. User feedback and error handling

- Show progress while loading, comparing, rendering, and building the merged PDF.
- Allow the user to cancel supported long-running comparisons.
- Display actionable errors when loading, rendering, comparing, or creating the merged PDF fails.
- Preserve access to comparison details and the merged-PDF download link after successful completion, until the inputs or comparison settings are changed.

## 8. Security and privacy

- Treat every user-supplied PDF as untrusted input. Parsing, rendering, image decoding, and PDF generation must fail safely on malformed or hostile files.
- Keep PDF processing local. Do not send file contents, extracted text, image data, filenames, or comparison results to remote services, analytics, or telemetry.
- Use maintained, locally bundled PDF libraries. Track their versions, review security advisories, and update them when security fixes are available. Do not load executable dependencies from untrusted or changing remote URLs.
- Preserve the browser's same-origin and sandbox protections. Do not execute PDF-supplied JavaScript, launch embedded actions, follow external links automatically, or run embedded files.
- Treat all text and metadata extracted from PDFs as untrusted when displaying it in the HTML UI. Escape or safely render it as text; do not insert it as executable HTML or script.
- Validate file type and PDF readability before processing. Apply reasonable limits for file count, file size, page count, rendered dimensions, memory use, and processing time to reduce denial-of-service risk from oversized or specially crafted documents.
- Surface parse and processing errors without exposing sensitive data, browser internals, or unnecessary local file paths. Do not log extracted PDF content.
- Release temporary object URLs, canvases, image bitmaps, PDF documents, and other large buffers when no longer needed, including on cancellation, errors, or when files are removed.
- Treat the merged PDF as sensitive output: it may contain content from every source document. Clearly identify it as a locally generated file and avoid unintended external sharing or persistence.
- The standalone local app does not require user accounts or network transport. If it is later hosted or gains remote storage/sharing, require an explicit security design covering authentication, authorization, secure transport, retention, and deletion before enabling those features.

## 9. Accuracy and limitations

- Difference boxes are approximate visual indicators and must not be treated as exact geometry.
- Wiring and drawing comparisons are visual comparisons, not semantic or engineering validation.
- Small changes may be missed; rendering, repositioning, font, line-weight, hatching, or rasterization differences may produce false positives.
- There is no OCR. Scanned pages can be compared visually, but their text cannot be extracted by the standard text-comparison feature.
- Users must inspect the original PDFs and verify important findings independently.

## 10. Acceptance criteria

1. A user can load, remove, and compare between two and eight PDFs entirely in the browser.
2. The user can run each comparison mode and choose its applicable reference and comparison options.
3. Page matching reports likely reordered and unmatched pages rather than silently treating them as identical.
4. The difference viewer navigates between active difference sheets and synchronizes the paired pages.
5. Dismissing a region removes it consistently from the viewer and merged report; restoring it brings it back.
6. Counts and navigation update when regions are dismissed or restored.
7. The merged PDF uses the selected layout and labels source files/pages, while reflecting page matching and dismissed regions.
8. The application states relevant comparison limitations and does not imply OCR, circuit validation, or engineering-intent validation.
9. Comparing PDFs does not upload their content or require a network connection.
10. PDF-derived content is treated as untrusted, displayed safely, and never executed as active content.
11. Processing and dependency practices reduce exposure to malicious PDFs, vulnerable libraries, and excessive resource consumption.
12. Temporary sensitive data is released when it is no longer needed, and errors do not disclose PDF contents.
