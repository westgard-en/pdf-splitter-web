/* PDF 분할·압축기 — 100% client-side PWA
 * Libraries (vendored, pinned):
 *   pdf-lib 1.17.1 · PDF.js 3.11.174 · JSZip 3.10.1
 */
(() => {
  'use strict';

  // ---------- constants ----------
  const SAFE_MB = 45;
  const SAFE_BYTES = SAFE_MB * 1024 * 1024;
  const WARN_BYTES = 150 * 1024 * 1024;
  const PREVIEW_LIMIT = 6;
  const MAX_CANVAS_DIM = 4096;
  const TOC_COVER_TITLE = '앞부분 (표지·차례)';
  const PRESETS = {
    normal: { dpi: 150, q: 0.75, name: '보통', detail: '150 DPI · 75%' },
    small: { dpi: 120, q: 0.65, name: '작게', detail: '120 DPI · 65%' },
    min: { dpi: 96, q: 0.55, name: '최소', detail: '96 DPI · 55%' },
  };
  const MODE_LABELS = {
    ranges: '구간 직접 선택',
    every: 'N쪽씩 자동 분할',
    toc: '목차(책갈피)별',
  };

  // ---------- element refs ----------
  const el = {};
  [
    'app', 'step-upload', 'step-split', 'step-compress', 'dropzone', 'file-input', 'file-loading', 'file-card',
    'file-first-thumb', 'file-name', 'file-size', 'file-pages', 'btn-change-file', 'file-warn', 'file-error',
    'tab-ranges', 'tab-every', 'tab-toc', 'tab-toc-dot', 'fs-split', 'panel-ranges', 'panel-every', 'panel-toc',
    'step-bookpage', 'fs-bookpage',
    'range-input', 'pdf-ref-input', 'pdf-ref-dec', 'pdf-ref-inc', 'offset-input', 'offset-dec', 'offset-inc',
    'offset-live', 'offset-reset', 'ref-range-hint', 'range-error',
    'pages-per-part', 'every-summary', 'every-error',
    'toc-list-wrap', 'toc-count', 'toc-check-all', 'toc-list', 'toc-empty', 'toc-help', 'toc-go-every', 'toc-go-ranges',
    'preview-block', 'preview-count', 'preview-strip',
    'prefix-input', 'chk-book-filename', 'name-example', 'chk-autosplit',
    'fs-compress', 'comp-lossless', 'comp-light', 'comp-card-lossless', 'comp-card-light', 'preset-wrap',
    'preset-normal', 'preset-small', 'preset-min', 'comp-estimate',
    'btn-generate', 'btn-generate-label', 'action-hint', 'action-error', 'progress-box', 'progress-text',
    'progress-pct', 'progress-track', 'progress-bar', 'progress-detail', 'btn-cancel',
    'summary-card', 'sum-file', 'sum-pages', 'sum-mode', 'sum-parts', 'sum-comp',
    'results-card', 'results-count', 'results-summary', 'btn-zip', 'btn-zip-label', 'results-stale', 'zip-note',
    'results-list',
    'btn-install', 'btn-install-2', 'install-modal', 'install-lead', 'install-steps', 'install-close', 'install-ok',
    'sw-status', 'toast',
  ].forEach((id) => { el[id] = document.getElementById(id); });

  const tabButtons = Array.from(document.querySelectorAll('.tab[data-mode]'));

  // ---------- state ----------
  const state = {
    file: null,
    fileUrl: null,
    fileToken: 0,
    pdfjsDoc: null,
    docLoadPromise: null,
    docToken: 0,
    pageCount: 0,
    mode: 'every',
    compression: 'lossless',
    preset: 'normal',
    tocRanges: null,
    tocSelected: new Set(),
    thumbCache: new Map(),
    estCache: Object.create(null),
    results: [],
    lastRun: null,
    lastInfo: { parts: [], errors: [], empty: true },
    working: false,
    cancelRequested: false,
    zipping: false,
    deferredPrompt: null,
    lastDeltaZero: true,
  };

  let previewTimer = null;
  let previewSeq = 0;
  let estimateTimer = null;
  let estimateSeq = 0;
  let toastTimer = null;

  // ---------- helpers ----------
  class CancelledError extends Error {
    constructor() {
      super('cancelled');
      this.name = 'CancelledError';
    }
  }

  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  function fmtMB(bytes) {
    const mb = bytes / 1048576;
    if (mb >= 100) return `${mb.toFixed(0)} MB`;
    if (mb >= 10) return `${mb.toFixed(1)} MB`;
    if (mb >= 0.01) return `${mb.toFixed(2)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  function pad3(n) {
    return String(n).padStart(3, '0');
  }

  function padNum(n, width) {
    return String(n).padStart(width, '0');
  }

  function bookPadWidth(maxPrinted) {
    return Math.max(3, String(Math.max(1, maxPrinted)).length);
  }

  function sanitizeName(name, maxLen = 40) {
    let s = String(name || '')
      .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[._\s]+|[._\s]+$/g, '');
    s = Array.from(s).slice(0, maxLen).join('');
    return s || '';
  }

  function pagesLabel(start, end) {
    return start === end ? `p.${start + 1}` : `p.${start + 1}–${end + 1}`;
  }

  function pdfRangeText(start, end) {
    return start === end ? `PDF ${start + 1}쪽` : `PDF ${start + 1}–${end + 1}쪽`;
  }

  function bookShortLabel(start, end, delta) {
    const ps = start + 1 + delta;
    const pe = end + 1 + delta;
    if (pe <= 0) {
      return start === end ? `앞쪽 (PDF ${start + 1})` : `앞쪽 (PDF ${start + 1}–${end + 1})`;
    }
    if (ps <= 0) {
      return `앞쪽 (PDF ${start + 1}–${-delta}) + 책 p.1–${pe}`;
    }
    return ps === pe ? `책 p.${ps}` : `책 p.${ps}–${pe}`;
  }

  function bookSpanText(delta, pageCount) {
    const ps = 1 + delta;
    const pe = pageCount + delta;
    if (pe <= 0) return `앞쪽 (PDF 1–${pageCount})`;
    if (ps <= 0) return `책 p.1–${pe} (앞 ${1 - ps}쪽 표지·목차)`;
    return ps === pe ? `책 p.${ps}` : `책 p.${ps}–${pe}`;
  }

  function printedCap(pdfPage, printed) {
    return printed <= 0 ? `앞쪽 (PDF ${pdfPage})` : `책 p.${printed}`;
  }

  function bookFileBase(prefix, pdfStart, pdfEnd, delta) {
    const ps = pdfStart + delta;
    const pe = pdfEnd + delta;
    if (ps <= 0) {
      return pdfStart === pdfEnd
        ? `${prefix}_pdf${pad3(pdfStart)}`
        : `${prefix}_pdf${pad3(pdfStart)}-${pad3(pdfEnd)}`;
    }
    const width = bookPadWidth(Math.max(1, (state.pageCount || pdfEnd) + delta));
    return ps === pe
      ? `${prefix}_p${padNum(ps, width)}`
      : `${prefix}_p${padNum(ps, width)}-${padNum(pe, width)}`;
  }

  function totalSize(results) {
    return results.reduce((sum, r) => sum + r.size, 0);
  }

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  }

  function showToast(message) {
    const t = el.toast;
    t.textContent = message;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
  }

  // ---------- pdf.js document lifecycle ----------
  function pdfjsOptionsFor(url) {
    const base = new URL('./', location.href);
    return {
      url,
      cMapUrl: new URL('vendor/cmaps/', base).href,
      cMapPacked: true,
      standardFontDataUrl: new URL('vendor/standard_fonts/', base).href,
      useSystemFonts: true,
    };
  }

  function ensurePdfjsDoc() {
    if (state.pdfjsDoc) return Promise.resolve(state.pdfjsDoc);
    if (state.docLoadPromise) return state.docLoadPromise;
    if (!state.fileUrl) return Promise.reject(new Error('PDF 파일이 없어요.'));
    const url = state.fileUrl;
    const token = state.docToken;
    const promise = window.pdfjsLib.getDocument(pdfjsOptionsFor(url)).promise.then((doc) => {
      if (state.fileUrl !== url || state.docToken !== token) {
        try { doc.destroy(); } catch (_) { /* noop */ }
        throw new Error('파일이 바뀌었어요.');
      }
      state.pdfjsDoc = doc;
      state.docLoadPromise = null;
      return doc;
    }, (err) => {
      state.docLoadPromise = null;
      throw err;
    });
    state.docLoadPromise = promise;
    return promise;
  }

  async function closePdfjsDoc() {
    state.docToken += 1;
    const doc = state.pdfjsDoc;
    state.pdfjsDoc = null;
    state.docLoadPromise = null;
    if (doc) {
      try { await doc.destroy(); } catch (_) { /* noop */ }
    }
  }

  // ---------- file loading ----------
  function setUploadedVisual(show) {
    el['step-upload'].classList.toggle('uploaded', !!show);
  }

  function setUploadLoading(on) {
    el['file-loading'].classList.toggle('hidden', !on);
    if (on) el['file-card'].classList.add('hidden');
  }

  function showFileError(message) {
    el['file-error'].textContent = message;
    el['file-error'].classList.remove('hidden');
  }

  function clearFileError() {
    el['file-error'].textContent = '';
    el['file-error'].classList.add('hidden');
  }

  function mapPdfError(err) {
    const name = (err && err.name) || '';
    const msg = String((err && err.message) || '');
    if (name === 'PasswordException' || /password/i.test(msg)) {
      return '암호가 걸린 PDF예요. 암호를 풀거나 잠금이 없는 PDF로 다시 저장한 뒤 열어 주세요.';
    }
    if (name === 'InvalidPDFException' || /invalid pdf/i.test(msg)) {
      return 'PDF 파일을 읽을 수 없어요. 파일이 손상됐거나 PDF가 아닐 수 있어요.';
    }
    if (/worker/i.test(msg)) {
      return 'PDF를 읽는 부품을 불러오지 못했어요. 페이지를 새로고침한 뒤 다시 시도해 주세요.';
    }
    return 'PDF를 여는 중 문제가 생겼어요. 다른 PDF 파일로 다시 시도해 주세요.';
  }

  function refreshLockState() {
    const editable = !!state.file && !state.working;
    el['step-bookpage'].classList.toggle('locked', !editable);
    el['step-split'].classList.toggle('locked', !editable);
    el['step-compress'].classList.toggle('locked', !editable);
    el['fs-bookpage'].disabled = !editable;
    el['fs-split'].disabled = !editable;
    el['fs-compress'].disabled = !editable;
    tabButtons.forEach((t) => { t.disabled = !editable; });
    el['btn-change-file'].disabled = state.working;
    el['step-upload'].classList.toggle('is-working', state.working);
    syncFilenameBookControl();
  }

  async function resetForNewFile() {
    state.fileToken += 1;
    state.file = null;
    state.pageCount = 0;
    state.tocRanges = null;
    state.tocSelected = new Set();
    state.thumbCache = new Map();
    state.estCache = Object.create(null);
    state.results = [];
    state.lastRun = null;
    state.lastInfo = { parts: [], errors: [], empty: true };
    state.working = false;
    state.cancelRequested = false;
    if (state.fileUrl) {
      try { URL.revokeObjectURL(state.fileUrl); } catch (_) { /* noop */ }
      state.fileUrl = null;
    }
    await closePdfjsDoc();

    clearTimeout(previewTimer);
    clearTimeout(estimateTimer);
    previewSeq += 1;
    estimateSeq += 1;

    el['file-card'].classList.add('hidden');
    el['file-loading'].classList.add('hidden');
    setUploadedVisual(false);
    el['file-warn'].classList.add('hidden');
    el['file-name'].textContent = '';
    el['file-name'].title = '';
    el['file-size'].textContent = '';
    el['file-pages'].textContent = '';
    el['file-first-thumb'].removeAttribute('src');
    el['range-input'].value = '';
    el['range-error'].textContent = '';
    el['range-error'].classList.add('hidden');
    el['every-error'].textContent = '';
    el['every-error'].classList.add('hidden');
    el['every-summary'].textContent = '';
    el['offset-live'].textContent = '';
    el['offset-live'].classList.remove('error');
    el['pdf-ref-input'].value = '1';
    el['offset-input'].value = '1';
    el['offset-reset'].classList.add('hidden');
    el['chk-book-filename'].checked = false;
    state.lastDeltaZero = true;
    updateOffsetRangeHint();
    el['comp-estimate'].textContent = '';
    el['toc-list'].innerHTML = '';
    el['toc-list-wrap'].classList.add('hidden');
    el['toc-empty'].classList.add('hidden');
    el['toc-help'].classList.remove('hidden');
    el['tab-toc-dot'].classList.add('hidden');
    el['preview-strip'].innerHTML = '';
    el['preview-count'].textContent = '';
    el['results-card'].classList.add('hidden');
    el['results-stale'].classList.add('hidden');
    el['results-list'].innerHTML = '';
    el['action-error'].classList.add('hidden');
    el['action-error'].textContent = '';
    el['progress-box'].classList.add('hidden');
    el['btn-cancel'].disabled = false;
    el['btn-cancel'].textContent = '취소';
    clearFileError();
    refreshLockState();
    updateSummary(state.lastInfo);
    updateGenerateState(state.lastInfo);
    updateNameExample(state.lastInfo);
  }

  async function handleFile(file) {
    if (state.working) {
      showToast('처리가 끝난 뒤에 파일을 바꿀 수 있어요.');
      return;
    }
    if (!file) return;
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    if (!isPdf) {
      showFileError('PDF 파일만 열 수 있어요. 확장자가 .pdf인 파일을 선택해 주세요.');
      return;
    }
    if (!file.size) {
      showFileError('비어 있는 파일이에요. 다른 PDF를 선택해 주세요.');
      return;
    }
    if (!window.pdfjsLib) {
      showFileError('PDF를 읽는 부품을 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.');
      return;
    }

    await resetForNewFile();
    clearFileError();
    const token = ++state.fileToken;
    const url = URL.createObjectURL(file);
    setUploadedVisual(true);
    setUploadLoading(true);

    try {
      const doc = await window.pdfjsLib.getDocument(pdfjsOptionsFor(url)).promise;
      if (token !== state.fileToken) {
        try { doc.destroy(); } catch (_) { /* noop */ }
        URL.revokeObjectURL(url);
        return;
      }
      state.file = file;
      state.fileUrl = url;
      state.pdfjsDoc = doc;
      state.pageCount = doc.numPages;
      state.tocRanges = await extractTocRanges(doc, doc.numPages);
      if (token !== state.fileToken) return;

      state.tocSelected = new Set((state.tocRanges || []).map((_, i) => i));

      // sensible defaults for the new file
      el['pages-per-part'].value = '20';
      el['pdf-ref-input'].value = '1';
      el['offset-input'].value = '1';
      el['range-input'].value = '';
      el['prefix-input'].value = sanitizeName((file.name || '').replace(/\.pdf$/i, ''), 40) || 'PDF';
      syncPageChips();
      updateOffsetRangeHint();
      updateOffsetLive();
      syncFilenameBookControl();

      renderFileInfo();
      renderTocList();
      setUploadLoading(false);
      el['file-card'].classList.remove('hidden');
      setUploadedVisual(true);
      refreshLockState();

      setMode('every', true);
      setCompression('lossless', true);
      setPreset('normal', true);
      updateNameExample(state.lastInfo);
      schedulePreview(0);

      // first-page thumbnail for the file card
      getThumb(0).then((thumbUrl) => {
        if (token !== state.fileToken) return;
        el['file-first-thumb'].src = thumbUrl;
      }).catch(() => { /* preview not critical */ });
    } catch (err) {
      if (token !== state.fileToken) return;
      try { URL.revokeObjectURL(url); } catch (_) { /* noop */ }
      setUploadLoading(false);
      setUploadedVisual(false);
      refreshLockState();
      showFileError(mapPdfError(err));
    }
  }

  function renderFileInfo() {
    const f = state.file;
    if (!f) return;
    el['file-name'].textContent = f.name;
    el['file-name'].title = f.name;
    el['file-size'].textContent = fmtMB(f.size);
    el['file-pages'].textContent = `전체 ${state.pageCount}쪽`;
    const warn = el['file-warn'];
    if (f.size >= WARN_BYTES) warn.classList.remove('hidden');
    else warn.classList.add('hidden');
  }

  // ---------- outline (PDF bookmarks) ----------
  async function resolveDestPage(doc, dest) {
    try {
      let d = dest;
      if (typeof d === 'string') d = await doc.getDestination(d);
      if (!Array.isArray(d) || d.length === 0) return null;
      const ref = d[0];
      if (Number.isInteger(ref)) return ref;
      if (ref && typeof ref === 'object' && typeof ref.num === 'number') {
        const idx = await doc.getPageIndex(ref);
        return Number.isInteger(idx) ? idx : null;
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  async function extractTocRanges(doc, totalPages) {
    let outline = null;
    try {
      outline = await doc.getOutline();
    } catch (_) {
      outline = null;
    }
    if (!Array.isArray(outline) || outline.length === 0) return null;

    const flat = [];
    const walk = (items, level) => {
      for (const item of items) {
        const title = String((item && item.title) || '').replace(/\s+/g, ' ').trim() || '제목 없음';
        flat.push({ level, title, dest: item && item.dest });
        if (item && Array.isArray(item.items) && item.items.length) walk(item.items, level + 1);
      }
    };
    walk(outline, 1);
    if (!flat.length) return null;

    for (const entry of flat) {
      entry.pageIndex = await resolveDestPage(doc, entry.dest);
    }
    const valid = flat.filter((e) => Number.isInteger(e.pageIndex) && e.pageIndex >= 0 && e.pageIndex < totalPages);
    if (valid.length < 2) return null;

    const minLevel = Math.min.apply(null, valid.map((e) => e.level));
    const top = valid.filter((e) => e.level === minLevel).sort((a, b) => a.pageIndex - b.pageIndex);
    const seen = new Set();
    const unique = [];
    for (const entry of top) {
      if (!seen.has(entry.pageIndex)) {
        seen.add(entry.pageIndex);
        unique.push(entry);
      }
    }
    if (unique.length < 2) return null;

    const ranges = [];
    if (unique[0].pageIndex > 0) {
      ranges.push({ start: 0, end: unique[0].pageIndex - 1, title: TOC_COVER_TITLE, cover: true });
    }
    for (let i = 0; i < unique.length; i += 1) {
      const start = unique[i].pageIndex;
      const end = i + 1 < unique.length ? unique[i + 1].pageIndex - 1 : totalPages - 1;
      if (end >= start) ranges.push({ start, end, title: unique[i].title });
    }
    return ranges.length >= 2 ? ranges : null;
  }

  function renderTocList() {
    const list = el['toc-list'];
    list.innerHTML = '';
    const has = !!state.tocRanges && state.tocRanges.length >= 2;
    el['tab-toc-dot'].classList.toggle('hidden', !has);
    el['toc-list-wrap'].classList.toggle('hidden', !has);
    el['toc-empty'].classList.toggle('hidden', !has || !state.file);
    el['toc-help'].classList.toggle('hidden', !has);
    if (!has) {
      updateTocCount();
      return;
    }
    const delta = readOffset();
    state.tocRanges.forEach((r, i) => {
      const checked = state.tocSelected.has(i);
      const label = document.createElement('label');
      label.className = `toc-item ${checked ? 'checked' : 'unchecked'}`;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = checked;
      cb.dataset.tocIndex = String(i);
      const info = document.createElement('span');
      info.className = 'toc-info';
      const title = document.createElement('span');
      title.className = 'toc-title';
      title.textContent = r.title;
      const range = document.createElement('span');
      range.className = 'toc-range';
      const pageCount = r.end - r.start + 1;
      if (delta !== 0) {
        range.classList.add('book');
        range.textContent = `${bookShortLabel(r.start, r.end, delta)} · ${pageCount}쪽`;
        const sub = document.createElement('span');
        sub.className = 'toc-sub';
        sub.textContent = `${pdfRangeText(r.start, r.end)}${r.cover ? ' · 책갈피 앞부분' : ''}`;
        info.append(title, range, sub);
      } else {
        range.textContent = `${pdfRangeText(r.start, r.end)} · ${pageCount}쪽${r.cover ? ' · 책갈피 앞부분' : ''}`;
        info.append(title, range);
      }
      label.append(cb, info);
      list.appendChild(label);
    });
    updateTocCount();
  }

  function updateTocCount() {
    const total = state.tocRanges ? state.tocRanges.length : 0;
    const selected = state.tocSelected.size;
    el['toc-count'].textContent = total ? `책갈피 ${total}개 중 ${selected}개 선택` : '';
    el['toc-check-all'].textContent = total > 0 && selected === total ? '전체 해제' : '전체 선택';
  }

  // ---------- range parsing ----------
  function pdfRefMax() {
    if (state.file && state.pageCount > 0) return Math.min(2000, state.pageCount);
    return 2000;
  }

  function readOffsetInfo() {
    const pdfRaw = el['pdf-ref-input'].value.trim();
    const bookRaw = el['offset-input'].value.trim();
    const pdfRef = Number(pdfRaw);
    const bookRef = Number(bookRaw);
    const maxPdf = pdfRefMax();
    if (pdfRaw === '' || !Number.isFinite(pdfRef)) {
      return { ok: false, which: 'pdf', reason: 'empty', maxPdf };
    }
    if (!Number.isInteger(pdfRef) || pdfRef < 1 || pdfRef > maxPdf) {
      return { ok: false, which: 'pdf', reason: 'range', maxPdf };
    }
    if (bookRaw === '' || !Number.isFinite(bookRef)) {
      return { ok: false, which: 'book', reason: 'empty', maxPdf };
    }
    if (!Number.isInteger(bookRef) || bookRef < -200 || bookRef > 2000) {
      return { ok: false, which: 'book', reason: 'range', maxPdf };
    }
    return { ok: true, pdfRef, bookRef, delta: bookRef - pdfRef, maxPdf };
  }

  function offsetErrorMessage(info) {
    if (info.which === 'pdf') {
      if (info.reason === 'empty') return 'PDF 기준 쪽을 숫자로 입력해 주세요.';
      return `PDF 기준 쪽은 1 ~ ${info.maxPdf} 사이 정수로 입력해 주세요.`;
    }
    if (info.reason === 'empty') return '책 인쇄 쪽을 숫자로 입력해 주세요.';
    return '책 인쇄 쪽은 −200 ~ 2000 사이 정수로 입력해 주세요.';
  }

  function readOffset() {
    const info = readOffsetInfo();
    return info.ok ? info.delta : 0;
  }

  function parseRangeText(text, totalPages, offset) {
    const norm = String(text || '')
      .replace(/[~～〜–—−]/g, '-')
      .replace(/(\d)\s*-\s*(\d)/g, '$1-$2')
      .trim();
    if (!norm) return { parts: [], errors: [], empty: true };

    const tokens = norm.split(/[\s,;，、/|]+/).filter(Boolean);
    const errors = [];
    const parts = [];
    const minPrinted = 1 + offset;
    const maxPrinted = totalPages + offset;
    const posMin = Math.max(1, minPrinted);
    const outOfRangeMessage = (token) => {
      if (offset === 0) return `‘${token}’은(는) ${minPrinted}~${maxPrinted}쪽 사이로 입력해 주세요.`;
      if (posMin > maxPrinted) return `‘${token}’은(는) 이 PDF에는 책 번호가 양수인 쪽이 없어요.`;
      const frontHint = offset < 0
        ? ` 앞 ${-offset}쪽(PDF 1–${-offset})은 표지·목차라 책 번호가 없어요.`
        : '';
      return `‘${token}’은(는) 책 ${posMin}~${maxPrinted}쪽 사이로 입력해 주세요.${frontHint}`;
    };
    for (const token of tokens) {
      const m = /^(-?\d+)(?:-(-?\d+))?$/.exec(token);
      if (!m) {
        if (errors.length < 4) errors.push(`‘${token}’은(는) 범위로 읽을 수 없어요. 예: 1-20`);
        continue;
      }
      const printedStart = parseInt(m[1], 10);
      const printedEnd = m[2] != null ? parseInt(m[2], 10) : printedStart;
      if (printedEnd < printedStart) {
        if (errors.length < 4) errors.push(`‘${token}’은(는) 시작 쪽이 끝 쪽보다 커요.`);
        continue;
      }
      const start = printedStart - offset; // 1-based PDF page
      const end = printedEnd - offset;
      if (start < 1 || end > totalPages) {
        if (errors.length < 4) errors.push(outOfRangeMessage(token));
        continue;
      }
      parts.push({ start: start - 1, end: end - 1, printedStart, printedEnd });
    }
    return { parts, errors, empty: false };
  }

  function computeParts() {
    if (!state.file) return { parts: [], errors: [], empty: true };

    const off = readOffsetInfo();
    if (!off.ok) {
      return { parts: [], errors: [offsetErrorMessage(off)], empty: false };
    }
    const delta = off.delta;

    if (state.mode === 'every') {
      const raw = el['pages-per-part'].value.trim();
      const n = Number(raw);
      if (raw === '' || !Number.isInteger(n) || n < 1) {
        return { parts: [], errors: ['쪽수는 1 이상의 정수로 입력해 주세요.'], empty: false };
      }
      if (n > 999) return { parts: [], errors: ['쪽수는 999 이하로 입력해 주세요.'], empty: false };
      const parts = [];
      for (let s = 0; s < state.pageCount; s += n) {
        parts.push({ start: s, end: Math.min(s + n - 1, state.pageCount - 1) });
      }
      return { parts, errors: [], empty: false };
    }

    if (state.mode === 'ranges') {
      return parseRangeText(el['range-input'].value, state.pageCount, delta);
    }

    // toc
    if (!state.tocRanges || state.tocRanges.length < 2) {
      return { parts: [], errors: [], empty: true, tocMissing: true };
    }
    const parts = state.tocRanges
      .filter((_, i) => state.tocSelected.has(i))
      .map((r) => ({ start: r.start, end: r.end, title: r.title }));
    if (!parts.length) return { parts: [], errors: ['목차에서 나눌 단원을 하나 이상 선택해 주세요.'], empty: false };
    return { parts, errors: [], empty: false };
  }

  // ---------- thumbnails ----------
  function getThumb(pageIndex) {
    if (state.thumbCache.has(pageIndex)) return Promise.resolve(state.thumbCache.get(pageIndex));
    const promise = (async () => {
      const doc = await ensurePdfjsDoc();
      const page = await doc.getPage(pageIndex + 1);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.max(0.12, Math.min(2.6, 200 / Math.max(1, base.width)));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, background: '#ffffff' }).promise;
      const url = canvas.toDataURL('image/jpeg', 0.82);
      canvas.width = 1;
      canvas.height = 1;
      return url;
    })();
    state.thumbCache.set(pageIndex, promise);
    promise.catch(() => {
      if (state.thumbCache.get(pageIndex) === promise) state.thumbCache.delete(pageIndex);
    });
    return promise;
  }

  function attachThumb(img, pageIndex, seq) {
    const frame = img.parentElement;
    getThumb(pageIndex).then((url) => {
      if (seq !== null && seq !== undefined && seq !== previewSeq) return;
      if (!img.isConnected) return;
      img.onload = () => frame.classList.add('loaded');
      img.onerror = () => frame.classList.add('failed');
      img.src = url;
      if (img.complete && img.naturalWidth) frame.classList.add('loaded');
    }).catch(() => {
      if ((seq === null || seq === undefined || seq === previewSeq) && img.isConnected) frame.classList.add('failed');
    });
  }

  function makeThumbFigure(role, pageIndex, caption, tip, front = false) {
    const fig = document.createElement('figure');
    const frame = document.createElement('div');
    frame.className = 'thumb-frame';
    frame.dataset.thumbRole = role;
    const ph = document.createElement('span');
    ph.className = 'thumb-ph';
    ph.setAttribute('aria-hidden', 'true');
    const img = document.createElement('img');
    img.alt = tip ? `${tip} 미리보기` : `${pageIndex + 1}쪽 미리보기`;
    img.decoding = 'async';
    frame.append(ph, img);
    const cap = document.createElement('figcaption');
    if (tip) cap.className = front ? 'book-cap front-cap' : 'book-cap';
    cap.textContent = caption;
    if (tip) cap.title = tip;
    fig.append(frame, cap);
    return { fig, img, frame };
  }

  // ---------- preview strip ----------
  function schedulePreview(delay = 160) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => { renderPreview(); }, delay);
  }

  function renderPreview() {
    const seq = ++previewSeq;
    const info = computeParts();
    state.lastInfo = info;
    updateSplitFeedback(info);
    updateSummary(info);
    updateGenerateState(info);
    updateNameExample(info);
    renderPreviewStrip(info, seq);
    if (state.compression === 'light' && !state.working) scheduleEstimate();
  }

  function renderPreviewStrip(info, seq) {
    const strip = el['preview-strip'];
    const countEl = el['preview-count'];
    strip.innerHTML = '';
    countEl.textContent = '';

    const showPlaceholder = (text) => {
      const div = document.createElement('div');
      div.className = 'preview-empty';
      div.textContent = text;
      strip.appendChild(div);
    };

    if (!state.file) {
      showPlaceholder('PDF를 불러오면 나눌 쪽을 미리 보여 드려요.');
      return;
    }
    if (info.errors.length) {
      showPlaceholder('입력한 내용을 고치면 미리보기가 나타나요.');
      return;
    }
    if (!info.parts.length) {
      let msg = '나눌 구간을 입력하면 시작·끝 쪽을 미리 보여 드려요.';
      if (state.mode === 'toc') {
        msg = info.tocMissing ? '책갈피가 없어 다른 분할 방식을 골라 주세요.' : '목차에서 나눌 단원을 하나 이상 선택해 주세요.';
      } else if (state.mode === 'every') {
        msg = '한 파일에 담을 쪽수를 1 이상 입력해 주세요.';
      }
      showPlaceholder(msg);
      return;
    }

    const shown = info.parts.slice(0, PREVIEW_LIMIT);
    countEl.textContent = `총 ${info.parts.length}개 중 ${shown.length}개`;
    const offset = readOffset();
    const hasBook = offset !== 0;

    shown.forEach((part, i) => {
      const card = document.createElement('article');
      card.className = 'pcard';

      const head = document.createElement('div');
      head.className = 'pcard-head';
      const idx = document.createElement('span');
      idx.className = 'pcard-idx';
      idx.textContent = String(i + 1);
      const range = document.createElement('span');
      range.className = 'pcard-range';
      if (hasBook) {
        range.textContent = bookShortLabel(part.start, part.end, offset);
      } else {
        range.textContent = pagesLabel(part.start, part.end);
      }
      const cnt = document.createElement('span');
      cnt.className = 'pcard-cnt';
      cnt.textContent = `${part.end - part.start + 1}쪽`;
      head.append(idx, range, cnt);
      card.appendChild(head);

      if (part.title) {
        const t = document.createElement('div');
        t.className = 'pcard-title';
        t.textContent = part.title;
        t.title = part.title;
        card.appendChild(t);
      }
      if (hasBook) {
        const sub = document.createElement('div');
        sub.className = 'pcard-sub';
        sub.textContent = pdfRangeText(part.start, part.end);
        card.appendChild(sub);
      }

      const thumbs = document.createElement('div');
      thumbs.className = 'pcard-thumbs';
      const single = part.start === part.end;
      let startCap, startTip, endCap, endTip;
      if (hasBook) {
        const ps = part.start + 1 + offset;
        const pe = part.end + 1 + offset;
        startCap = printedCap(part.start + 1, ps);
        startTip = ps <= 0
          ? `앞쪽(표지·목차) · PDF ${part.start + 1}쪽`
          : (single ? `책 ${ps}쪽 (PDF ${part.start + 1}쪽)` : `시작 · 책 ${ps}쪽 (PDF ${part.start + 1}쪽)`);
        endCap = printedCap(part.end + 1, pe);
        endTip = pe <= 0
          ? `앞쪽(표지·목차) · PDF ${part.end + 1}쪽`
          : (single ? `책 ${pe}쪽 (PDF ${part.end + 1}쪽)` : `끝 · 책 ${pe}쪽 (PDF ${part.end + 1}쪽)`);
      } else {
        startCap = single ? `p.${part.start + 1}` : `시작 p.${part.start + 1}`;
        endCap = `끝 p.${part.end + 1}`;
      }
      const startFig = makeThumbFigure('start', part.start, startCap, startTip, hasBook && part.start + 1 + offset <= 0);
      thumbs.appendChild(startFig.fig);
      let endFig = null;
      if (!single) {
        endFig = makeThumbFigure('end', part.end, endCap, endTip, hasBook && part.end + 1 + offset <= 0);
        thumbs.appendChild(endFig.fig);
      }
      card.appendChild(thumbs);
      strip.appendChild(card);

      attachThumb(startFig.img, part.start, seq);
      if (endFig) attachThumb(endFig.img, part.end, seq);
    });

    if (info.parts.length > PREVIEW_LIMIT) {
      const more = document.createElement('div');
      more.className = 'preview-more';
      more.textContent = `+ ${info.parts.length - PREVIEW_LIMIT}개 더 있어요`;
      strip.appendChild(more);
    }
  }

  function updateNameExample(info) {
    const prefix = sanitizeName(el['prefix-input'].value, 40) || '원본이름';
    const parts = info && info.parts ? info.parts : [];
    const delta = readOffset();
    const bookNames = delta !== 0 && el['chk-book-filename'].checked;
    let s = 1;
    let e = Math.min(20, state.pageCount || 20);
    if (parts.length) {
      s = parts[0].start + 1;
      e = parts[0].end + 1;
    }
    if (bookNames) {
      el['name-example'].textContent = `${bookFileBase(prefix, s, e, delta)}.pdf`;
    } else {
      el['name-example'].textContent = `${prefix}_p${pad3(s)}-${pad3(e)}.pdf`;
    }
  }

  function updateSplitFeedback(info) {
    const errors = info.errors || [];
    const rangeErr = el['range-error'];
    if (state.mode === 'ranges' && errors.length && !info.empty) {
      rangeErr.textContent = errors.slice(0, 3).join(' ');
      rangeErr.classList.remove('hidden');
    } else {
      rangeErr.textContent = '';
      rangeErr.classList.add('hidden');
    }

    const everyErr = el['every-error'];
    if (state.mode === 'every' && errors.length) {
      everyErr.textContent = errors.slice(0, 2).join(' ');
      everyErr.classList.remove('hidden');
    } else {
      everyErr.textContent = '';
      everyErr.classList.add('hidden');
    }

    const everySummary = el['every-summary'];
    if (state.file && state.mode === 'every' && !errors.length) {
      const n = Number(el['pages-per-part'].value);
      const count = Math.ceil(state.pageCount / n);
      const delta = readOffset();
      const bookNote = delta !== 0
        ? ` · ${bookSpanText(delta, state.pageCount)}`
        : '';
      everySummary.textContent = (count <= 1
        ? `전체 ${state.pageCount}쪽 → 나누지 않고 1개 파일`
        : `전체 ${state.pageCount}쪽 → ${n}쪽씩 ${count}개 파일`) + bookNote;
    } else {
      everySummary.textContent = '';
    }

    if (state.file && state.mode === 'toc') {
      const has = !!state.tocRanges;
      el['toc-list-wrap'].classList.toggle('hidden', !has);
      el['toc-empty'].classList.toggle('hidden', has);
      el['toc-help'].classList.toggle('hidden', !has);
    }
  }

  function updateSummary(info) {
    const f = state.file;
    el['sum-file'].textContent = f ? f.name : '아직 없어요';
    el['sum-file'].title = f ? f.name : '';
    const delta = readOffset();
    if (f) {
      el['sum-pages'].textContent = delta !== 0
        ? `전체 ${state.pageCount}쪽 · ${bookSpanText(delta, state.pageCount)}`
        : `전체 ${state.pageCount}쪽`;
    } else {
      el['sum-pages'].textContent = '—';
    }

    let modeTxt = '—';
    if (f) {
      if (state.mode === 'every') {
        const n = Number(el['pages-per-part'].value);
        modeTxt = Number.isInteger(n) && n > 0 ? `${n}쪽씩 자동 분할` : MODE_LABELS.every;
      } else if (state.mode === 'toc') {
        modeTxt = state.tocRanges ? MODE_LABELS.toc : '목차 없음';
      } else {
        modeTxt = MODE_LABELS.ranges;
      }
    }
    el['sum-mode'].textContent = modeTxt;

    const parts = (info && info.parts) || [];
    const errors = (info && info.errors) || [];
    if (f && parts.length && !errors.length) el['sum-parts'].textContent = `${parts.length}개 파일`;
    else if (f && errors.length) el['sum-parts'].textContent = '입력 확인 필요';
    else if (f && info && info.tocMissing) el['sum-parts'].textContent = '책갈피 없음';
    else el['sum-parts'].textContent = '—';

    el['sum-comp'].textContent = state.compression === 'light'
      ? `가볍게 압축 · ${PRESETS[state.preset].name}`
      : '원본 화질 그대로 (무손실)';
  }

  function updateGenerateState(info) {
    const hasFile = !!state.file;
    const parts = (info && info.parts) || [];
    const errors = (info && info.errors) || [];
    const can = hasFile && !state.working && parts.length > 0 && errors.length === 0;
    el['btn-generate'].disabled = !can;
    el['btn-generate-label'].textContent = state.working ? '처리 중…' : 'PDF 분할 시작';

    let hint = '먼저 PDF 파일을 불러와 주세요.';
    if (hasFile) {
      if (state.working) hint = '처리하고 있어요. 잠시만 기다려 주세요…';
      else if (errors.length) hint = errors[0];
      else if (info && info.tocMissing) hint = '이 PDF에는 책갈피(목차)가 없어요. 다른 분할 방식을 골라 주세요.';
      else if (!parts.length) {
        if (state.mode === 'ranges') hint = '나눌 쪽 범위를 입력해 주세요.';
        else if (state.mode === 'toc') hint = '목차에서 나눌 단원을 하나 이상 골라 주세요.';
        else hint = '한 파일에 담을 쪽수를 1 이상 입력해 주세요.';
      } else {
        const pageSum = parts.reduce((n, p) => n + p.end - p.start + 1, 0);
        const comp = state.compression === 'light'
          ? `가볍게 압축(${PRESETS[state.preset].name})`
          : '원본 화질 그대로';
        hint = `총 ${parts.length}개 파일 · ${pageSum}쪽 · ${comp}`;
      }
    }
    el['action-hint'].textContent = hint;
  }

  function markOptionsChanged() {
    if (!state.file) return;
    if (state.results.length && !state.working) el['results-stale'].classList.remove('hidden');
  }

  // ---------- mode / compression controls ----------
  function setMode(mode, silent = false) {
    if (!MODE_LABELS[mode]) return;
    state.mode = mode;
    tabButtons.forEach((t) => {
      const on = t.dataset.mode === mode;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
    });
    el['panel-ranges'].hidden = mode !== 'ranges';
    el['panel-every'].hidden = mode !== 'every';
    el['panel-toc'].hidden = mode !== 'toc';
    if (state.file) {
      renderTocList();
      if (!silent) markOptionsChanged();
      schedulePreview(0);
    } else {
      updateSummary(state.lastInfo);
      updateGenerateState(state.lastInfo);
    }
  }

  function setCompression(value, silent = false) {
    state.compression = value === 'light' ? 'light' : 'lossless';
    const light = state.compression === 'light';
    el['comp-lossless'].checked = !light;
    el['comp-light'].checked = light;
    el['comp-card-lossless'].classList.toggle('selected', !light);
    el['comp-card-light'].classList.toggle('selected', light);
    el['preset-wrap'].classList.toggle('hidden', !light);
    if (!light) {
      clearTimeout(estimateTimer);
      estimateSeq += 1;
      el['comp-estimate'].textContent = '';
      el['comp-estimate'].classList.remove('warn');
    }
    if (!silent) markOptionsChanged();
    updateSummary(state.lastInfo);
    updateGenerateState(state.lastInfo);
    if (light && state.file && !state.working) scheduleEstimate();
  }

  function setPreset(value, silent = false) {
    state.preset = PRESETS[value] ? value : 'normal';
    ['normal', 'small', 'min'].forEach((key) => {
      const input = el[`preset-${key}`];
      const on = key === state.preset;
      input.checked = on;
      input.closest('.preset').classList.toggle('selected', on);
    });
    if (!silent) markOptionsChanged();
    updateSummary(state.lastInfo);
    updateGenerateState(state.lastInfo);
    if (state.compression === 'light' && state.file && !state.working) scheduleEstimate();
  }

  function syncPageChips() {
    const raw = el['pages-per-part'].value.trim();
    const n = Number(raw);
    document.querySelectorAll('.chip[data-pages]').forEach((chip) => {
      chip.classList.toggle('active', Number(chip.dataset.pages) === n);
    });
  }

  function updateOffsetRangeHint() {
    const hint = el['ref-range-hint'];
    if (!hint) return;
    hint.textContent = state.file && state.pageCount > 0
      ? `이 PDF: PDF 기준 쪽 1–${pdfRefMax()} · 책 인쇄 쪽 −200–2000`
      : 'PDF 기준 쪽 1–2000 · 책 인쇄 쪽 −200–2000';
  }

  function updateOffsetLive() {
    const info = readOffsetInfo();
    const live = el['offset-live'];
    const resetBtn = el['offset-reset'];
    const pdfRaw = el['pdf-ref-input'].value.trim();
    const bookRaw = el['offset-input'].value.trim();
    const showReset = pdfRaw !== '1' || bookRaw !== '1';
    resetBtn.classList.toggle('hidden', !showReset);
    if (!info.ok) {
      live.classList.add('error');
      live.textContent = offsetErrorMessage(info);
      return;
    }
    live.classList.remove('error');
    const n = state.pageCount || 0;
    const delta = info.delta;
    if (delta === 0) {
      live.textContent = n
        ? `지금 설정: PDF 쪽수 그대로 사용 중 (1–${n}쪽)`
        : '지금 설정: PDF 쪽수 그대로 사용 중';
      return;
    }
    const sign = delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`;
    if (!n) {
      live.textContent = `지금 설정: 차이 ${sign}쪽`;
      return;
    }
    const ps = 1 + delta;
    const pe = n + delta;
    if (pe <= 0) {
      live.textContent = `지금 설정: 차이 ${sign}쪽 · 이 PDF는 모두 앞쪽(표지·목차) 번호예요 (PDF 1–${n}쪽)`;
      return;
    }
    if (ps <= 0) {
      const front = 1 - ps;
      live.textContent = `지금 설정: 차이 ${sign}쪽 · 책 인쇄 p.1–${pe} (PDF ${front + 1}–${n}쪽, 앞 ${front}쪽 표지·목차)`;
      return;
    }
    live.textContent = (ps === pe
      ? `지금 설정: 차이 ${sign}쪽 · 책 인쇄 p.${ps} (PDF 1–${n}쪽)`
      : `지금 설정: 차이 ${sign}쪽 · 책 인쇄 p.${ps}–${pe} (PDF 1–${n}쪽)`);
  }

  function syncFilenameBookControl() {
    const chk = el['chk-book-filename'];
    const info = readOffsetInfo();
    if (!info.ok) {
      chk.disabled = true;
      return;
    }
    if (info.delta === 0) {
      chk.checked = false;
      chk.disabled = true;
      state.lastDeltaZero = true;
    } else {
      chk.disabled = state.working || !state.file;
      if (state.lastDeltaZero) chk.checked = true;
      state.lastDeltaZero = false;
    }
  }

  function onOffsetChanged() {
    updateOffsetLive();
    syncFilenameBookControl();
    if (state.file) {
      renderTocList();
      markOptionsChanged();
      schedulePreview(0);
    } else {
      updateNameExample(state.lastInfo);
      updateSummary(state.lastInfo);
      updateGenerateState(state.lastInfo);
    }
  }

  function stepRefField(input, delta, min, max) {
    if (!state.file || state.working) return;
    const raw = input.value.trim();
    let cur = raw !== '' && Number.isFinite(Number(raw)) ? Math.round(Number(raw)) : min;
    cur = Math.max(min, Math.min(max, cur));
    input.value = String(Math.max(min, Math.min(max, cur + delta)));
    onOffsetChanged();
  }

  function stepPdfRef(delta) {
    stepRefField(el['pdf-ref-input'], delta, 1, pdfRefMax());
  }

  function stepBookRef(delta) {
    stepRefField(el['offset-input'], delta, -200, 2000);
  }

  // ---------- compression size estimate ----------
  function scheduleEstimate(delay = 280) {
    clearTimeout(estimateTimer);
    if (state.compression !== 'light' || !state.file || state.working) return;
    estimateTimer = setTimeout(() => { runEstimate(); }, delay);
  }

  async function runEstimate() {
    const seq = ++estimateSeq;
    const info = computeParts();
    if (!state.file || state.compression !== 'light' || state.working) return;
    if (!info.parts.length || info.errors.length) {
      el['comp-estimate'].textContent = '';
      return;
    }
    const presetKey = state.preset;
    const preset = PRESETS[presetKey];
    const samplePage = info.parts[0].start;
    const totalPages = info.parts.reduce((n, p) => n + p.end - p.start + 1, 0);
    const cacheKey = `${presetKey}:${samplePage}`;
    const box = el['comp-estimate'];
    box.textContent = '예상 용량을 계산하는 중…';
    box.classList.remove('warn');

    try {
      let perPage = state.estCache[cacheKey];
      if (perPage == null) {
        const doc = await ensurePdfjsDoc();
        const sample = await renderPageJpeg(doc, samplePage, preset);
        perPage = sample.jpeg.length + 3000;
        state.estCache[cacheKey] = perPage;
      }
      if (seq !== estimateSeq) return;
      if (state.compression !== 'light' || !state.file) return;

      const est = perPage * totalPages;
      const orig = state.file.size;
      const warn = est >= orig * 0.92;
      box.innerHTML = '';
      box.classList.toggle('warn', warn);
      box.append('예상 용량: ');
      const strong = document.createElement('strong');
      strong.textContent = `약 ${fmtMB(est)}`;
      box.append(strong);
      const span = document.createElement('span');
      span.className = 'muted';
      span.textContent = ` (원본 ${fmtMB(orig)} · ${totalPages}쪽 · 표본 1쪽 기준)`;
      box.append(span);
      if (warn) {
        const note = document.createElement('span');
        note.className = 'est-note';
        note.textContent = '원본보다 작아지지 않을 수 있어요. 사진이 많은 교과서가 아니면 ‘원본 화질 그대로’를 추천해요.';
        box.append(note);
      }
    } catch (err) {
      if (seq === estimateSeq) {
        box.classList.remove('warn');
        box.textContent = '예상 용량을 계산하지 못했어요. (분할은 그대로 할 수 있어요)';
      }
    }
  }

  // ---------- page rendering for compression ----------
  async function renderPageJpeg(doc, pageIndex, preset) {
    const page = await doc.getPage(pageIndex + 1);
    const base = page.getViewport({ scale: 1 });
    let scale = preset.dpi / 72;
    const longest = Math.max(base.width, base.height) * scale;
    if (longest > MAX_CANVAS_DIM) scale *= MAX_CANVAS_DIM / longest;
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, background: '#ffffff' }).promise;
    const blob = await new Promise((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', preset.q);
    });
    if (!blob) throw new Error('페이지 이미지를 만들지 못했어요.');
    const jpeg = new Uint8Array(await blob.arrayBuffer());
    canvas.width = 0;
    canvas.height = 0;
    return { jpeg, width: base.width, height: base.height };
  }

  function applyPartMeta(doc, item, compressed) {
    try {
      doc.setProducer(compressed ? 'PDF 분할·압축기 (이미지 경량화)' : 'PDF 분할·압축기');
      doc.setCreator('PDF 분할·압축기');
      doc.setTitle(item.title ? `${item.title} (${pagesLabel(item.start, item.end)})` : pagesLabel(item.start, item.end));
      const now = new Date();
      doc.setCreationDate(now);
      doc.setModificationDate(now);
    } catch (_) {
      /* metadata is optional */
    }
  }

  async function buildLosslessPart(srcDoc, item) {
    const out = await window.PDFLib.PDFDocument.create();
    const indices = [];
    for (let i = item.start; i <= item.end; i += 1) indices.push(i);
    const copied = await out.copyPages(srcDoc, indices);
    for (const page of copied) out.addPage(page);
    applyPartMeta(out, item, false);
    return out.save();
  }

  async function buildCompressedPart(doc, item, preset, onPage) {
    const out = await window.PDFLib.PDFDocument.create();
    for (let i = item.start; i <= item.end; i += 1) {
      if (state.cancelRequested) throw new CancelledError();
      if (onPage) onPage(i, i - item.start + 1);
      await tick();
      const rendered = await renderPageJpeg(doc, i, preset);
      if (state.cancelRequested) throw new CancelledError();
      const image = await out.embedJpg(rendered.jpeg);
      const page = out.addPage([rendered.width, rendered.height]);
      page.drawImage(image, { x: 0, y: 0, width: rendered.width, height: rendered.height });
      await tick();
    }
    applyPartMeta(out, item, true);
    return out.save();
  }

  // ---------- progress ----------
  function showProgress(on) {
    el['progress-box'].classList.toggle('hidden', !on);
    if (on) {
      try { el['progress-box'].scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) { /* noop */ }
    }
  }

  function setProgress(fraction, text, detail) {
    const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)));
    el['progress-bar'].style.width = `${pct}%`;
    el['progress-pct'].textContent = `${pct}%`;
    el['progress-track'].setAttribute('aria-valuenow', String(pct));
    if (text != null) el['progress-text'].textContent = text;
    if (detail != null) el['progress-detail'].textContent = detail;
  }

  // ---------- generate ----------
  async function generate() {
    if (state.working || !state.file) return;
    const initialInfo = computeParts();
    if (!initialInfo.parts.length || initialInfo.errors.length) return;
    if (!window.PDFLib || !window.JSZip) {
      el['action-error'].textContent = 'PDF를 만드는 부품을 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.';
      el['action-error'].classList.remove('hidden');
      return;
    }

    const parts = initialInfo.parts.map((p) => ({ ...p }));
    const isLight = state.compression === 'light';
    const preset = PRESETS[state.preset];
    const autoSplit = el['chk-autosplit'].checked;
    const prefix = sanitizeName(el['prefix-input'].value || state.file.name.replace(/\.pdf$/i, ''), 40) || 'part';
    const totalPages = parts.reduce((n, p) => n + p.end - p.start + 1, 0);
    const runOffset = readOffsetInfo();
    const offsetDelta = runOffset.ok ? runOffset.delta : 0;
    const bookNames = offsetDelta !== 0 && el['chk-book-filename'].checked;
    const runMeta = {
      mode: state.mode,
      offset: offsetDelta,
      bookNames,
      compression: state.compression,
      preset: state.preset,
    };

    state.working = true;
    state.cancelRequested = false;
    state.results = [];
    state.lastRun = runMeta;
    clearTimeout(estimateTimer);
    estimateSeq += 1;
    clearTimeout(previewTimer);
    previewSeq += 1;

    el['results-card'].classList.add('hidden');
    el['results-stale'].classList.add('hidden');
    el['results-list'].innerHTML = '';
    el['action-error'].classList.add('hidden');
    el['action-error'].textContent = '';
    el['btn-cancel'].disabled = false;
    el['btn-cancel'].textContent = '취소';

    refreshLockState();
    updateGenerateState(initialInfo);
    showProgress(true);
    setProgress(0, '준비 중…', `전체 ${totalPages}쪽`);

    const jobs = [];

    try {
      await tick();

      if (!isLight) {
        // Free the pdf.js worker copy while pdf-lib holds the file, to lower peak memory.
        await closePdfjsDoc();
        setProgress(0, 'PDF 구조를 읽는 중…', state.file.name);
        await tick();
        const fileBytes = await state.file.arrayBuffer();
        let srcDoc;
        try {
          srcDoc = await window.PDFLib.PDFDocument.load(fileBytes, { ignoreEncryption: true, updateMetadata: false });
        } catch (loadErr) {
          const e = new Error('load-failed');
          e.cause = loadErr;
          throw e;
        }
        const queue = parts.map((p) => ({ ...p }));
        let donePages = 0;
        while (queue.length) {
          if (state.cancelRequested) throw new CancelledError();
          const item = queue.shift();
          const itemLabel = pagesLabel(item.start, item.end);
          setProgress(donePages / totalPages, `PDF 만드는 중… (${itemLabel})`, `${donePages} / ${totalPages}쪽 · ${jobs.length}개 완료`);
          await tick();
          const bytes = await buildLosslessPart(srcDoc, item);
          const count = item.end - item.start + 1;
          if (autoSplit && bytes.length > SAFE_BYTES && count > 1) {
            const mid = Math.floor((item.start + item.end) / 2);
            // keep page order: the left half is processed first
            queue.unshift({ start: item.start, end: mid, title: item.title }, { start: mid + 1, end: item.end, title: item.title });
            continue;
          }
          jobs.push({ start: item.start, end: item.end, title: item.title, blob: new Blob([bytes], { type: 'application/pdf' }), size: bytes.length });
          donePages += count;
          setProgress(donePages / totalPages, `PDF 만드는 중… (${itemLabel})`, `${donePages} / ${totalPages}쪽 · ${jobs.length}개 완료`);
          await tick();
        }
        srcDoc = null;
      } else {
        const doc = await ensurePdfjsDoc();
        const queue = parts.map((p) => ({ ...p }));
        let donePages = 0;
        while (queue.length) {
          if (state.cancelRequested) throw new CancelledError();
          const item = queue.shift();
          const itemPages = item.end - item.start + 1;
          const label = item.title ? item.title : pagesLabel(item.start, item.end);
          const bytes = await buildCompressedPart(doc, item, preset, (pageIdx, indexInPart) => {
            if (state.cancelRequested) throw new CancelledError();
            setProgress(
              Math.min(0.995, (donePages + indexInPart - 1) / totalPages),
              `압축해서 PDF 만드는 중… (${label})`,
              `${donePages + indexInPart - 1} / ${totalPages}쪽`
            );
          });
          if (state.cancelRequested) throw new CancelledError();
          if (autoSplit && bytes.length > SAFE_BYTES && itemPages > 1) {
            const mid = Math.floor((item.start + item.end) / 2);
            queue.unshift({ start: item.start, end: mid, title: item.title }, { start: mid + 1, end: item.end, title: item.title });
            continue;
          }
          jobs.push({ start: item.start, end: item.end, title: item.title, blob: new Blob([bytes], { type: 'application/pdf' }), size: bytes.length });
          donePages += itemPages;
          setProgress(donePages / totalPages, `압축해서 PDF 만드는 중… (${label})`, `${donePages} / ${totalPages}쪽 · ${jobs.length}개 완료`);
          await tick();
        }
      }

      if (state.cancelRequested) throw new CancelledError();
      if (!jobs.length) throw new Error('no-results');

      // Sequential filenames by final page range
      const usedNames = new Set();
      state.results = jobs.map((job) => {
        let base;
        if (bookNames) {
          base = bookFileBase(prefix, job.start + 1, job.end + 1, offsetDelta);
        } else {
          base = `${prefix}_p${pad3(job.start + 1)}-${pad3(job.end + 1)}`;
        }
        let name = `${base}.pdf`;
        let k = 2;
        while (usedNames.has(name)) {
          name = `${base}_${k}.pdf`;
          k += 1;
        }
        usedNames.add(name);
        return { ...job, name };
      });

      setProgress(1, '완료!', `${state.results.length}개 파일 · ${fmtMB(totalSize(state.results))}`);
      renderResults();
      el['results-card'].classList.remove('hidden');
      showToast(isLight
        ? `가볍게 압축해서 ${state.results.length}개로 나눴어요`
        : `${state.results.length}개 파일로 나눴어요`);
      try { el['results-card'].scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) { /* noop */ }
    } catch (err) {
      state.results = [];
      if (err instanceof CancelledError) {
        showToast('작업을 취소했어요. 다시 시작할 수 있어요.');
      } else {
        console.error('[pdf-splitter] generate failed:', err);
        const raw = String((err && err.message) || '') + ' ' + String((err && err.cause && err.cause.message) || '');
        const encrypted = /encrypt|password/i.test(raw);
        el['action-error'].textContent = encrypted
          ? '이 PDF는 암호가 걸려 있거나 열기 제한이 있어요. 잠금이 없는 PDF로 다시 저장한 뒤 시도해 주세요.'
          : '처리 중 문제가 생겼어요. 파일이 너무 크거나 손상됐을 수 있어요. ‘원본 화질 그대로’로 먼저 시도해 보거나 PC에서 다시 실행해 주세요.';
        el['action-error'].classList.remove('hidden');
        showToast('처리하지 못했어요');
      }
    } finally {
      state.working = false;
      state.cancelRequested = false;
      showProgress(false);
      el['btn-cancel'].disabled = false;
      el['btn-cancel'].textContent = '취소';
      refreshLockState();
      const info = computeParts();
      state.lastInfo = info;
      updateGenerateState(info);
    }
  }

  // ---------- results ----------
  function renderResults() {
    const list = el['results-list'];
    list.innerHTML = '';
    const results = state.results;
    const count = results.length;
    const total = totalSize(results);
    const maxBytes = results.reduce((m, r) => Math.max(m, r.size), 0);
    const run = state.lastRun || { mode: state.mode, offset: readOffset(), compression: state.compression, preset: state.preset };
    const preset = PRESETS[run.preset] || PRESETS.normal;

    el['results-count'].textContent = `총 ${count}개`;
    const compTxt = run.compression === 'light'
      ? `가볍게 압축 · ${preset.name} (${preset.detail})`
      : '원본 화질 그대로 (무손실)';
    el['results-summary'].textContent = `합계 ${fmtMB(total)} · 가장 큰 파일 ${fmtMB(maxBytes)} · ${compTxt}`;
    el['zip-note'].textContent = `‘전체 ZIP 다운로드’를 누르면 PDF ${count}개가 든 ZIP 파일 하나로 받을 수 있어요.`;
    el['results-stale'].classList.add('hidden');

    results.forEach((r, i) => {
      const item = document.createElement('article');
      item.className = 'result-item';
      item.dataset.resultIndex = String(i);

      const thumb = document.createElement('div');
      thumb.className = 'result-thumb';
      const frame = document.createElement('div');
      frame.className = 'thumb-frame';
      const ph = document.createElement('span');
      ph.className = 'thumb-ph';
      ph.setAttribute('aria-hidden', 'true');
      const img = document.createElement('img');
      img.alt = `${r.start + 1}쪽 미리보기`;
      img.decoding = 'async';
      frame.append(ph, img);
      thumb.appendChild(frame);

      const info = document.createElement('div');
      info.className = 'result-info';
      const name = document.createElement('div');
      name.className = 'result-name';
      name.textContent = r.name;
      info.appendChild(name);
      if (r.title) {
        const title = document.createElement('div');
        title.className = 'result-title';
        title.textContent = r.title;
        info.appendChild(title);
      }
      const range = document.createElement('div');
      const pages = r.end - r.start + 1;
      if (run.offset !== 0) {
        range.className = 'result-range book';
        range.textContent = `${bookShortLabel(r.start, r.end, run.offset)} · ${pages}쪽`;
        info.appendChild(range);
        const sub = document.createElement('div');
        sub.className = 'result-sub';
        sub.textContent = pdfRangeText(r.start, r.end);
        info.appendChild(sub);
      } else {
        range.className = 'result-range';
        range.textContent = `${pdfRangeText(r.start, r.end)} · ${pages}쪽`;
        info.appendChild(range);
      }

      const main = document.createElement('div');
      main.className = 'result-main';
      main.append(thumb, info);

      const meta = document.createElement('div');
      meta.className = 'result-meta';
      const size = document.createElement('span');
      size.className = 'size';
      size.textContent = fmtMB(r.size);
      const badge = document.createElement('span');
      const safe = r.size <= SAFE_BYTES;
      badge.className = `badge ${safe ? 'safe' : 'over'}`;
      badge.textContent = safe ? `≤ ${SAFE_MB}MB 안전` : `> ${SAFE_MB}MB`;
      meta.append(size, badge);

      const dl = document.createElement('button');
      dl.type = 'button';
      dl.className = 'btn subtle sm result-dl';
      dl.dataset.downloadIndex = String(i);
      dl.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M12 4v11m0 0 4-4m-4 4-4-4M5 20h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg><span>다운로드</span>';
      dl.setAttribute('aria-label', `${r.name} 다운로드`);

      const footer = document.createElement('div');
      footer.className = 'result-footer';
      footer.append(meta, dl);

      item.append(main, footer);
      list.appendChild(item);

      attachThumb(img, r.start, null);
    });
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => {
      try { URL.revokeObjectURL(url); } catch (_) { /* noop */ }
    }, 30000);
  }

  async function onZipClick() {
    if (state.zipping || !state.results.length) return;
    state.zipping = true;
    const btn = el['btn-zip'];
    const label = el['btn-zip-label'];
    const originalLabel = label.textContent;
    btn.disabled = true;
    label.textContent = 'ZIP 만드는 중… 0%';
    try {
      const zip = new window.JSZip();
      state.results.forEach((r) => zip.file(r.name, r.blob));
      const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE', streamFiles: false }, (meta) => {
        label.textContent = `ZIP 만드는 중… ${Math.round(meta.percent)}%`;
      });
      const prefix = sanitizeName(el['prefix-input'].value || (state.file ? state.file.name.replace(/\.pdf$/i, '') : ''), 40) || 'PDF';
      downloadBlob(blob, `${prefix}_분할.zip`);
      showToast(`ZIP 파일을 저장했어요 (PDF ${state.results.length}개)`);
    } catch (err) {
      console.error('[pdf-splitter] zip failed:', err);
      showToast('ZIP 파일을 만들지 못했어요. 개별 다운로드를 이용해 주세요.');
    } finally {
      state.zipping = false;
      btn.disabled = false;
      label.textContent = originalLabel;
    }
  }

  // ---------- install (PWA) ----------
  function openInstallGuide() {
    const ua = navigator.userAgent || '';
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/i.test(ua);
    let lead;
    let steps;
    if (isStandalone()) {
      lead = '지금 이미 앱처럼 전체 화면으로 실행 중이에요.';
      steps = ['홈 화면이나 앱 목록의 ‘PDF 분할기’ 아이콘으로 바로 열 수 있어요.'];
    } else if (isAndroid) {
      lead = 'Android Chrome에서 두어 번 누르면 홈 화면에 앱처럼 설치돼요.';
      steps = [
        'Chrome 주소창 오른쪽 <strong>⋮</strong> 메뉴를 누르세요.',
        '<strong>홈 화면에 추가</strong>를 고르세요.',
        '‘<strong>설치</strong>’를 누르면 끝! 홈 화면에 ‘PDF 분할기’ 아이콘이 생겨요.',
      ];
    } else if (isIOS) {
      lead = 'iPhone · iPad의 Safari에서 홈 화면에 추가할 수 있어요.';
      steps = [
        '아래 <strong>공유</strong> 버튼을 누르세요.',
        '<strong>홈 화면에 추가</strong>를 선택하세요.',
        '오른쪽 위 <strong>추가</strong>를 누르면 끝!',
      ];
    } else {
      lead = 'PC Chrome · Edge에서도 앱처럼 설치할 수 있어요.';
      steps = [
        '주소창 오른쪽의 <strong>설치</strong> 아이콘(모니터 + 화살표)을 누르세요.',
        '또는 <strong>⋮</strong> 메뉴 → <strong>앱 설치</strong>(또는 ‘Chrome 앱으로 설치’)를 고르세요.',
        '설치하면 작업표시줄·바탕화면에서 앱 창처럼 열려요.',
      ];
    }
    el['install-lead'].textContent = lead;
    el['install-steps'].innerHTML = '';
    steps.forEach((step) => {
      const li = document.createElement('li');
      li.innerHTML = step;
      el['install-steps'].appendChild(li);
    });
    el['install-modal'].classList.remove('hidden');
    el['install-close'].focus();
  }

  function closeInstallGuide() {
    el['install-modal'].classList.add('hidden');
  }

  async function triggerInstall() {
    if (isStandalone()) {
      showToast('이미 앱처럼 실행 중이에요');
      return;
    }
    if (state.deferredPrompt) {
      const evt = state.deferredPrompt;
      state.deferredPrompt = null;
      try {
        evt.prompt();
        const choice = await evt.userChoice;
        if (choice && choice.outcome === 'accepted') showToast('설치를 시작했어요');
      } catch (_) { /* noop */ }
      return;
    }
    openInstallGuide();
  }

  // ---------- service worker ----------
  async function initServiceWorker() {
    const status = el['sw-status'];
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') {
      status.textContent = '이 브라우저는 오프라인 미지원';
      status.classList.add('off');
      return;
    }
    try {
      await navigator.serviceWorker.register('./sw.js', { scope: './' });
      await navigator.serviceWorker.ready;
      status.textContent = '오프라인 사용 준비 완료';
      status.classList.add('ok');
    } catch (err) {
      console.warn('[pdf-splitter] service worker registration failed:', err);
      status.textContent = '오프라인 준비 실패 (온라인은 정상)';
      status.classList.add('off');
    }
  }

  // ---------- events ----------
  function bindEvents() {
    // file picker
    el['file-input'].addEventListener('change', (e) => {
      const input = e.target;
      const file = input.files && input.files[0];
      input.value = '';
      if (file) handleFile(file);
    });
    el['btn-change-file'].addEventListener('click', () => {
      if (state.working) return;
      el['file-input'].click();
    });

    // drag & drop (whole upload card)
    const uploadStep = el['step-upload'];
    ['dragenter', 'dragover'].forEach((type) => {
      uploadStep.addEventListener(type, (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (state.working) return;
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        uploadStep.classList.add('dragging');
      });
    });
    uploadStep.addEventListener('dragleave', (e) => {
      if (!uploadStep.contains(e.relatedTarget)) uploadStep.classList.remove('dragging');
    });
    uploadStep.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      uploadStep.classList.remove('dragging');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleFile(file);
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());

    // tabs
    tabButtons.forEach((tab, index) => {
      tab.addEventListener('click', () => {
        if (tab.disabled || state.working) return;
        setMode(tab.dataset.mode);
      });
      tab.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        let next = index;
        if (e.key === 'ArrowLeft') next = (index + tabButtons.length - 1) % tabButtons.length;
        if (e.key === 'ArrowRight') next = (index + 1) % tabButtons.length;
        if (e.key === 'Home') next = 0;
        if (e.key === 'End') next = tabButtons.length - 1;
        const target = tabButtons[next];
        if (target.disabled) return;
        target.focus();
        setMode(target.dataset.mode);
      });
    });

    // ranges panel
    el['range-input'].addEventListener('input', () => {
      markOptionsChanged();
      schedulePreview(140);
    });
    const onRefInput = () => {
      updateOffsetLive();
      syncFilenameBookControl();
      if (state.file) renderTocList();
      markOptionsChanged();
      schedulePreview(140);
    };
    el['pdf-ref-input'].addEventListener('input', onRefInput);
    el['pdf-ref-input'].addEventListener('blur', () => {
      const maxPdf = pdfRefMax();
      const raw = el['pdf-ref-input'].value.trim();
      if (raw === '') {
        el['pdf-ref-input'].value = '1';
      } else {
        const n = Number(raw);
        if (!Number.isFinite(n) || Math.round(n) < 1) el['pdf-ref-input'].value = '1';
        else if (Math.round(n) > maxPdf) el['pdf-ref-input'].value = String(maxPdf);
        else if (!Number.isInteger(n)) el['pdf-ref-input'].value = String(Math.round(n));
      }
      onOffsetChanged();
    });
    el['offset-input'].addEventListener('input', onRefInput);
    el['offset-input'].addEventListener('blur', () => {
      const raw = el['offset-input'].value.trim();
      if (raw === '') {
        el['offset-input'].value = '1';
      } else {
        const n = Number(raw);
        if (!Number.isFinite(n)) el['offset-input'].value = '1';
        else if (Math.round(n) < -200) el['offset-input'].value = '-200';
        else if (Math.round(n) > 2000) el['offset-input'].value = '2000';
        else if (!Number.isInteger(n)) el['offset-input'].value = String(Math.round(n));
      }
      onOffsetChanged();
    });
    el['pdf-ref-dec'].addEventListener('click', () => stepPdfRef(-1));
    el['pdf-ref-inc'].addEventListener('click', () => stepPdfRef(1));
    el['offset-dec'].addEventListener('click', () => stepBookRef(-1));
    el['offset-inc'].addEventListener('click', () => stepBookRef(1));
    el['offset-reset'].addEventListener('click', () => {
      if (!state.file || state.working) return;
      el['pdf-ref-input'].value = '1';
      el['offset-input'].value = '1';
      onOffsetChanged();
    });
    el['chk-book-filename'].addEventListener('change', () => {
      updateNameExample(state.lastInfo);
      markOptionsChanged();
    });

    // every panel
    el['pages-per-part'].addEventListener('input', () => {
      syncPageChips();
      markOptionsChanged();
      schedulePreview(140);
    });
    document.querySelectorAll('.chip[data-pages]').forEach((chip) => {
      chip.addEventListener('click', () => {
        if (!state.file || state.working) return;
        el['pages-per-part'].value = chip.dataset.pages;
        syncPageChips();
        markOptionsChanged();
        schedulePreview(0);
      });
    });

    // toc panel
    el['toc-list'].addEventListener('change', (e) => {
      const cb = e.target.closest('input[data-toc-index]');
      if (!cb) return;
      const idx = Number(cb.dataset.tocIndex);
      if (cb.checked) state.tocSelected.add(idx);
      else state.tocSelected.delete(idx);
      const row = cb.closest('.toc-item');
      if (row) {
        row.classList.toggle('checked', cb.checked);
        row.classList.toggle('unchecked', !cb.checked);
      }
      updateTocCount();
      markOptionsChanged();
      schedulePreview(0);
    });
    el['toc-check-all'].addEventListener('click', () => {
      if (!state.tocRanges || state.working) return;
      const all = state.tocSelected.size === state.tocRanges.length;
      if (all) state.tocSelected = new Set();
      else state.tocSelected = new Set(state.tocRanges.map((_, i) => i));
      el['toc-list'].querySelectorAll('input[data-toc-index]').forEach((cb) => {
        const checked = state.tocSelected.has(Number(cb.dataset.tocIndex));
        cb.checked = checked;
        const row = cb.closest('.toc-item');
        if (row) {
          row.classList.toggle('checked', checked);
          row.classList.toggle('unchecked', !checked);
        }
      });
      updateTocCount();
      markOptionsChanged();
      schedulePreview(0);
    });
    el['toc-go-every'].addEventListener('click', () => {
      if (state.working) return;
      setMode('every');
    });
    el['toc-go-ranges'].addEventListener('click', () => {
      if (state.working) return;
      setMode('ranges');
      el['range-input'].focus();
    });

    // name prefix / auto split
    el['prefix-input'].addEventListener('input', () => {
      updateNameExample(state.lastInfo);
      markOptionsChanged();
    });
    el['chk-autosplit'].addEventListener('change', markOptionsChanged);

    // compression
    el['comp-lossless'].addEventListener('change', () => {
      if (el['comp-lossless'].checked) setCompression('lossless');
    });
    el['comp-light'].addEventListener('change', () => {
      if (el['comp-light'].checked) setCompression('light');
    });
    ['normal', 'small', 'min'].forEach((key) => {
      el[`preset-${key}`].addEventListener('change', (e) => {
        if (e.target.checked) setPreset(key);
      });
    });

    // generate / cancel
    el['btn-generate'].addEventListener('click', generate);
    el['btn-cancel'].addEventListener('click', () => {
      if (!state.working) return;
      state.cancelRequested = true;
      el['btn-cancel'].disabled = true;
      el['btn-cancel'].textContent = '취소 중…';
      el['progress-text'].textContent = '취소하는 중…';
    });

    // results
    el['results-list'].addEventListener('click', (e) => {
      const btn = e.target.closest('[data-download-index]');
      if (!btn) return;
      const idx = Number(btn.dataset.downloadIndex);
      const r = state.results[idx];
      if (!r) return;
      downloadBlob(r.blob, r.name);
      showToast(`${r.name} 저장을 시작했어요`);
    });
    el['btn-zip'].addEventListener('click', onZipClick);

    // install
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredPrompt = e;
    });
    window.addEventListener('appinstalled', () => {
      state.deferredPrompt = null;
      showToast('홈 화면에 앱으로 설치했어요');
    });
    el['btn-install'].addEventListener('click', triggerInstall);
    el['btn-install-2'].addEventListener('click', openInstallGuide);
    el['install-close'].addEventListener('click', closeInstallGuide);
    el['install-ok'].addEventListener('click', closeInstallGuide);
    el['install-modal'].addEventListener('click', (e) => {
      if (e.target && e.target.dataset && e.target.dataset.close) closeInstallGuide();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !el['install-modal'].classList.contains('hidden')) closeInstallGuide();
    });
  }

  // ---------- init ----------
  function init() {
    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.js', new URL('./', location.href)).href;
    }
    bindEvents();
    if (el['prefix-input'].value === '') el['prefix-input'].value = '';
    syncPageChips();
    setCompression('lossless', true);
    setPreset('normal', true);
    refreshLockState();
    syncFilenameBookControl();
    updateOffsetRangeHint();
    updateSummary(state.lastInfo);
    updateGenerateState(state.lastInfo);
    updateNameExample(state.lastInfo);
    renderPreviewStrip({ parts: [], errors: [], empty: true }, ++previewSeq);
    initServiceWorker();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
