'use strict';

const pdfSpacing = 12;
const pdfCachePixels = (navigator.deviceMemory || 4) >= 8 ? 22_000_000 : 12_000_000;
const pdfCachePages = 12;

class PdfStream {
  constructor(scroll, pages, original = false) {
    this.scroll = scroll;
    this.pages = pages;
    this.original = original;
    this.slots = [];
    this.visible = new Set();
    this.mounted = new Map();
    this.direction = 1;
    this.scrollFrame = null;
    scroll.addEventListener('scroll', () => this.scheduleScroll(), {passive:true});
    new ResizeObserver(() => this.layout()).observe(scroll);
  }

  open(pdf, page = 1) {
    this.path = pdf?.path;
    this.document = pdf?.id;
    this.marks = pdf?.reading || {notes:[], ink:[]};
    this.active = null;
    this.widthKey = '';
    this.anchor = {page, fraction:0};
    this.programmaticTop = null;
    this.direction = 1;
    this.lastTop = 0;
    this.windowKey = '';
    this.windowSlots = [];
    this.mounted.clear();
    this.visible.clear();
    this.slots = (pdf?.page_sizes || []).map(([width, height], index) => {
      const frame = node('div', null, 'paper-page');
      frame.dataset.page = index + 1;
      return {stream:this, page:index + 1, aspect:height / width, frame};
    });
    const markup = document.createDocumentFragment();
    for (const slot of this.slots) markup.append(slot.frame);
    this.pages.replaceChildren(markup);
    this.setActive(page);
    this.layout();
  }

  layout() {
    const viewportWidth = this.scroll.clientWidth;
    const viewportHeight = this.scroll.clientHeight;
    if (!this.slots.length || !viewportWidth) return;
    const resized = viewportWidth !== this.viewportWidth || viewportHeight !== this.viewportHeight;
    this.viewportWidth = viewportWidth;
    this.viewportHeight = viewportHeight;
    const zoom = $(this.original ? 'page-zoom' : 'compare-zoom').value;
    const padding = pdfSpacing * 2;
    const width = zoom === 'fit' || zoom === 'page' ? Math.max(80, viewportWidth - padding) : Number(zoom);
    const height = zoom === 'page' ? Math.max(80, viewportHeight - padding) : Infinity;
    const density = Math.min(2.5, Math.max(window.devicePixelRatio || 1, 1.65));
    const key = `${width}/${height}/${density}`;
    const anchor = this.position();
    if (key === this.widthKey) {
      if (resized) this.jump(anchor);
      return;
    }
    this.widthKey = key;
    let top = pdfSpacing;
    for (const slot of this.slots) {
      slot.width = Math.max(1, Math.floor(Math.min(width, height / slot.aspect)));
      slot.height = Math.max(1, Math.round(slot.width * slot.aspect));
      slot.pixelWidth = Math.max(300, Math.min(2800, Math.ceil(slot.width * density / 64) * 64));
      slot.top = top;
      top += slot.height + pdfSpacing;
      slot.frame.style.width = `${slot.width}px`;
      slot.frame.style.height = `${slot.height}px`;
    }
    this.windowKey = '';
    this.jump(anchor);
    paintAnnotations(this);
  }

  pageAt(offset) {
    let low = 0, high = this.slots.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const slot = this.slots[middle];
      if (slot.top + slot.height < offset) low = middle + 1;
      else high = middle;
    }
    return this.slots[low];
  }

  position() {
    return this.anchor;
  }

  measurePosition() {
    const y = this.scroll.scrollTop + pdfSpacing;
    const slot = this.pageAt(y);
    return slot ? {page:slot.page, fraction:Math.max(0, Math.min(1, (y - slot.top) / slot.height))} : {page:1, fraction:0};
  }

  jump(anchor) {
    const slot = this.slots[anchor.page - 1];
    if (!slot) return;
    this.anchor = anchor;
    if (!this.original && state.anchor === null && !reading.stroke && this.active?.page !== anchor.page) {
      if (markStream() === this) clearSelection();
      this.setActive(anchor.page);
    }
    if (this.widthKey && this.scroll.clientWidth) {
      const top = Math.max(0, Math.min(slot.top + anchor.fraction * slot.height - pdfSpacing,
        this.scroll.scrollHeight - this.scroll.clientHeight));
      if (Math.abs(top - this.scroll.scrollTop) >= 1) this.scroll.scrollTop = top;
      this.programmaticTop = this.scroll.scrollTop;
      this.scheduleScroll();
    }
  }

  scheduleScroll() {
    if (this.scrollFrame !== null) return;
    this.scrollFrame = requestAnimationFrame(() => {
      this.scrollFrame = null;
      this.scrolled();
    });
  }

  scrolled() {
    if (!this.slots.length || !this.scroll.clientWidth) return;
    // A larger viewport can clamp scrollTop before ResizeObserver runs.
    if (this.viewportWidth !== this.scroll.clientWidth || this.viewportHeight !== this.scroll.clientHeight) this.layout();
    const top = this.scroll.scrollTop;
    if (top !== this.lastTop) this.direction = Math.sign(top - this.lastTop);
    this.lastTop = top;
    if (top !== this.programmaticTop) {
      this.anchor = this.measurePosition();
      this.programmaticTop = null;
      syncPdfScroll(this);
    }
    this.prefetch();
    if (this === markStream()) {
      if (annotation.selectionMenu || annotation.selected) placeAnnotationTools();
      if (reading.followPage) placeFollowTranslation();
    }
  }

  prefetch() {
    const top = this.scroll.scrollTop;
    const first = this.pageAt(top).page;
    const last = this.pageAt(top + this.scroll.clientHeight).page;
    const key = [first, last, this.direction, this.active?.page].join('/');
    if (key !== this.windowKey) {
      this.windowKey = key;
      const onScreen = this.slots.slice(first - 1, last);
      this.windowSlots = [...onScreen];
      if (this.active && !onScreen.includes(this.active)) this.windowSlots.push(this.active);
      const cost = slot => slot.pixelWidth * Math.min(4200, Math.ceil(slot.pixelWidth * slot.aspect));
      let pixels = this.windowSlots.reduce((sum, slot) => sum + cost(slot), 0);
      const neighbors = this.direction > 0 ? [last + 1, first - 1, last + 2, last + 3] : [first - 1, last + 1, first - 2, first - 3];
      for (const page of neighbors) {
        const slot = this.slots[page - 1];
        if (!slot || this.windowSlots.includes(slot) || pixels + cost(slot) > pdfCachePixels) continue;
        pixels += cost(slot);
        this.windowSlots.push(slot);
      }
      this.visible = new Set(this.windowSlots);
      for (const slot of onScreen) if (slot.result) this.touch(slot);
      this.trimCache();
    }
    if (!this.rendering && !paneResizing.active) this.renderVisible();
  }

  async renderVisible() {
    this.rendering = true;
    try {
      const next = () => this.windowSlots.find(slot => slot.result?.widthKey !== slot.pixelWidth && slot.error !== slot.pixelWidth);
      for (let slot = next(); slot && !paneResizing.active; slot = next()) await this.render(slot);
    } finally { this.rendering = false; }
  }

  touch(slot) {
    this.mounted.delete(slot);
    this.mounted.set(slot, slot.result.width * slot.result.height);
  }

  trimCache() {
    let pixels = 0;
    for (const size of this.mounted.values()) pixels += size;
    for (const [slot, size] of this.mounted) {
      if (pixels <= pdfCachePixels && this.mounted.size <= pdfCachePages) break;
      if (this.visible.has(slot) || slot === this.active) continue;
      this.mounted.delete(slot);
      this.unmount(slot);
      pixels -= size;
    }
  }

  mount(slot, image) {
    const previous = slot.image;
    slot.image = image;
    if (previous) {
      previous.replaceWith(image);
      if (slot === this.active) this.markActive(slot);
      return;
    }
    slot.frame.replaceChildren(slot.image);
    slot.annotations = node('div', null, 'page-overlay');
    slot.ink = node('canvas', null, 'page-overlay page-ink');
    slot.selection = node('div', null, 'page-overlay');
    for (const layer of [slot.annotations, slot.ink, slot.selection]) layer.setAttribute('aria-hidden', 'true');
    slot.frame.append(slot.annotations, slot.ink, slot.selection);
    if (slot === this.active) this.markActive(slot);
  }

  unmount(slot) {
    slot.frame.replaceChildren();
    slot.image = null;
    slot.annotations = null;
    slot.ink = null;
    slot.selection = null;
    slot.result = null;
    slot.error = null;
  }

  markActive(slot, enabled = true) {
    if (!this.original) return;
    const labels = {frame:'paper-page', image:'page-image', annotations:'page-annotations', ink:'page-ink', selection:'page-selection'};
    for (const [key, id] of Object.entries(labels)) {
      if (!slot?.[key]) continue;
      if (enabled) slot[key].id = id;
      else slot[key].removeAttribute('id');
    }
  }

  setActive(page) {
    const slot = this.slots[page - 1];
    if (slot === this.active) return;
    this.markActive(this.active, false);
    this.active = slot;
    this.markActive(slot);
  }

  async render(slot, recognize = false) {
    if (!slot || !slot.pixelWidth) return;
    if (slot.pending) {
      await slot.pending;
      if (!recognize) return;
    }
    const width = slot.pixelWidth;
    if (!recognize && slot.result?.widthKey === width) return;
    const pending = this.fetch(slot, width, recognize);
    slot.pending = pending;
    try { await pending; }
    finally { if (slot.pending === pending) slot.pending = null; }
  }

  async fetch(slot, width, recognize) {
    try {
      const {image, ...result} = await call('read_page', this.path, slot.page, width, recognize);
      if (this.slots[slot.page - 1] !== slot || slot.pixelWidth !== width) return;
      if (slot.result?.widthKey !== width || !slot.image) {
        const decoded = node('img');
        decoded.alt = `${this.original ? '原文' : '译文'}第 ${slot.page} 页`;
        decoded.draggable = false;
        decoded.src = `data:image/png;base64,${image}`;
        await decoded.decode();
        if (this.slots[slot.page - 1] !== slot || slot.pixelWidth !== width) return;
        this.mount(slot, decoded);
      }
      slot.result = {...result, page:slot.page, widthKey:width};
      slot.error = null;
      this.touch(slot);
      this.trimCache();
      paintPageAnnotations(slot);
      if (this.original && slot === this.active) showActiveRender(slot);
      if (!this.original && slot === this.active) refreshMarkControls();
    } catch (error) {
      if (this.slots[slot.page - 1] !== slot) return;
      slot.error = width;
      if (!slot.result && this.visible.has(slot)) slot.frame.replaceChildren(node('p', problem(error), 'pdf-page-error'));
      if (this.original && slot === this.active) $('reader-status').textContent = problem(error);
    }
  }
}

let originalPdf, translatedPdf;

function initPdfWorkspace() {
  originalPdf = new PdfStream($('paper-scroll'), $('original-pages'), true);
  translatedPdf = new PdfStream($('compare-scroll'), $('compare-pages'));
  bind('page-zoom', 'change', () => originalPdf.layout());
  bind('compare-zoom', 'change', () => translatedPdf.layout());
  bind('compare-link', 'click', () => {
    const link = $('compare-link');
    const enabled = link.getAttribute('aria-pressed') !== 'true';
    link.setAttribute('aria-pressed', String(enabled));
    if (enabled) translatedPdf.jump(originalPdf.position());
    updateFullTranslation();
  });
}

function pdfsLinked() {
  return !$('translated-card').hidden && translatedPdf.slots.length && $('compare-link').getAttribute('aria-pressed') === 'true';
}

function syncPdfScroll(stream) {
  const anchor = stream.position();
  const linked = pdfsLinked();
  if (stream === translatedPdf && state.anchor === null && !reading.stroke && stream.active?.page !== anchor.page) {
    if (markStream() === stream) clearSelection();
    stream.setActive(anchor.page);
    refreshMarkControls();
  }
  if (stream === originalPdf || linked) {
    if (state.anchor === null && !reading.stroke) focusOriginalPage(anchor.page);
    if (linked) (stream === originalPdf ? translatedPdf : originalPdf).jump(anchor);
  }
  if (stream === translatedPdf || linked) {
    const label = $('compare-page');
    const text = `第 ${anchor.page} 页`;
    if (label.textContent !== text) label.textContent = text;
  }
}

function navigatePdfs(page, fraction = 0) {
  const anchor = {page, fraction};
  focusOriginalPage(page);
  originalPdf.jump(anchor);
  if (pdfsLinked()) {
    translatedPdf.jump(anchor);
    $('compare-page').textContent = `第 ${page} 页`;
  }
  return originalPdf.render(originalPdf.active);
}

function focusOriginalPage(page) {
  if (page === state.page && originalPdf.active?.page === page) return;
  if (markStream() === originalPdf) clearSelection();
  state.page = page;
  originalPdf.setActive(page);
  showActiveRender(originalPdf.active);
  updateComposer();
  recordReadingPosition(state.paper, page);
}

function showActiveRender(slot) {
  state.render = slot?.result || null;
  const result = state.render;
  suggestForPage(result);
  $('reader-status').textContent = result ? (result.words.length ? (result.ocr ? '已识别本页文字，可拖选。' : '滚动连续阅读，拖选正文可翻译。') : '本页缺少文字层，可点击「识别本页」。') : `正在加载第 ${state.page} 页…`;
  if (slot?.selection && markStream() === originalPdf) paintSelection();
  updateReaderButtons();
  placeFollowTranslation();
}
