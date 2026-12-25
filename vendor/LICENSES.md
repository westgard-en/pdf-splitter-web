# Vendored libraries

All files below are pinned copies fetched on 2026-12-25 and served locally so the PWA works offline.
No CDN or remote script is loaded at runtime.

| Library | Version | File(s) | Source | License |
| --- | --- | --- | --- | --- |
| pdf-lib | 1.17.1 | `pdf-lib.min.js` | https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js | MIT |
| PDF.js (pdfjs-dist) | 3.11.174 | `pdf.min.js`, `pdf.worker.min.js`, `cmaps/`, `standard_fonts/` | https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/ · https://unpkg.com/pdfjs-dist@3.11.174/ | Apache-2.0 (see `cmaps/LICENSE`, `standard_fonts/LICENSE_*`) |
| JSZip | 3.10.1 | `jszip.min.js` | https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js | MIT or GPL-3.0 (dual) |

- `cmaps/` (169 `.bcmap` files + LICENSE) and `standard_fonts/` (16 files + LICENSEs) come from `pdfjs-dist@3.11.174` and are required by PDF.js for some Korean/complex-script PDFs and built-in PDF fonts.
- File hashes were not altered; only the delivery is local.
