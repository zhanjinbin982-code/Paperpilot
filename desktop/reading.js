'use strict';

const readingDefaults = {theme:'paper', color:'standard', statusbar:true, companion:true, minutes:25, follow:false,
  resume_reading:true, markup_color:'yellow', pen_color:'purple', pen_width:3, companion_bubbles:true, weather_city:''};
const readerPanes = ['info', 'translate', 'notes', 'find'];
const readingTips = [
  '先看摘要和结论，记下一句你认为最重要的发现。',
  '遇到陌生术语时，先划选它，再结合上下文追问。',
  '看图表时，找一下横纵轴、对照组和误差指标。',
  '读完方法部分，试着用自己的话写下实验流程。',
];
const reading = {options:{...readingDefaults}, pane:'info', notes:[], summary:null, summarizing:new Set(),
  searchVersion:0, noteDraft:null, followPage:false, docked:false, tools:true, immersive:false, fullscreenPending:false,
  elapsed:0, tick:performance.now(), paused:false, reminded:0, tip:0, positionQueue:Promise.resolve(),
  tool:'select', ink:[], stroke:null, pendingStrokes:[], inkFrame:0,
  comparing:false, comparePdf:null, compareLoading:false, compareVersion:0,
  translationTask:null, translationErrors:new Map()};

function applyReadingPreferences(options) {
  Object.assign(reading.options, options);
  const {theme, color, companion, statusbar, minutes, follow} = reading.options;
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.color = color;
  for (const tile of all('[data-theme-choice]')) tile.setAttribute('aria-pressed', String(tile.dataset.themeChoice === theme));
  $('color-accessible').checked = color === 'accessible';
  $('companion-enabled').checked = companion;
  $('statusbar-visible').checked = statusbar;
  $('resume-reading').checked = reading.options.resume_reading;
  $('pen-width').value = reading.options.pen_width;
  $('reader-status').hidden = !statusbar;
  $('reading-reminder').value = minutes;
  $('reading-reminder').disabled = !companion;
  $('follow-toggle').setAttribute('aria-pressed', String(follow));
  $('companion').hidden = !companion;
  if (!companion) setCompanion(false);
  applyCompanionPreferences();
  if (!follow) closeFollowTranslation();
  syncReaderLayout();
  paintAnnotations();
  refreshMarkControls();
}

async function changeReadingPreference(key, value) {
  await call('reading_preference', key, value);
  applyReadingPreferences({[key]:value});
  if (key === 'minutes') reading.reminded = Math.floor(reading.elapsed / (value * 60000));
}

function setReaderPane(pane, focus=false) {
  const changed = reading.pane !== pane;
  reading.pane = pane;
  for (const key of readerPanes) {
    const active = key === pane;
    const tab = $(`reader-tab-${key}`);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    $(`reader-pane-${key}`).hidden = !active;
    if (active && focus) tab.focus();
  }
  if (changed) revealStudioContent($(`reader-pane-${pane}`), 24);
}

function syncChatDock() {
  const dock = $('reader-chat-dock');
  const content = $('chat-content');
  const active = state.view === 'reader' && reading.docked && Boolean(state.paper);
  const destination = active ? dock : $('chat-parking');
  if (content.parentElement !== destination) destination.append(content);
  dock.hidden = !active;
  const inspector = $('reader-inspector');
  inspector.hidden = !reading.tools && !active;
  inspector.classList.toggle('has-docked-chat', active);
  inspector.classList.toggle('chat-only', !reading.tools);
  $('reader-layout').classList.toggle('tools-hidden', inspector.hidden);
  syncReaderLayout();
  $('reader-tools').setAttribute('aria-pressed', String(reading.tools));
  $('reader-chat').setAttribute('aria-pressed', String(reading.docked));
  if (active) scrollChat();
}

function setChatDock(open, focus=false) {
  reading.docked = open;
  syncChatDock();
  if (open) revealStudioContent($('reader-chat-dock'));
  if (open && focus) $('chat-input').focus();
}

function setReaderTools(open) {
  reading.tools = open;
  syncChatDock();
}

async function readTranslatedDocument(job, canOpen=() => true) {
  try {
    const source = job.mono ? await call('reader_result_source', job.id) : '';
    const path = source || await call('reader_result', job.id);
    if (!canOpen()) return;
    show('reader');
    if (await openPaper(path, source ? job.id : '') && source) setCompareOpen(true);
  } catch (error) { toast(problem(error), true); }
}

function updateReadingTools() {
  const hasPaper = Boolean(state.paper);
  for (const id of ['reader-focus', 'reader-chat', 'reader-tools', 'reader-compare', 'new-note', 'paper-query', 'find-paper', 'follow-toggle', 'page-comment']) $(id).disabled = !hasPaper;
  for (const item of all('[data-paper-tool]')) item.disabled = !hasPaper;
  refreshMarkControls();
  $('annotate-selection').disabled = !hasPaper || !state.range || !$('selection-text').value.trim();
  $('companion').hidden = !reading.options.companion;
  $('reading-clock').hidden = !hasPaper;
  $('companion-name').hidden = hasPaper;
  $('companion-pause').disabled = !hasPaper;
  $('companion-question').disabled = !hasPaper;
  $('companion-form').querySelector('button').disabled = !hasPaper;
  $('paper-summarize').disabled = !hasPaper || reading.summarizing.has(state.paper?.id);
}

function openReadingDetails(paper, replaced) {
  reading.notes = paper.reading.notes;
  reading.ink = paper.reading.ink;
  reading.summary = paper.reading.summary;
  if (replaced) {
    resetMarkupHistory();
    reading.searchVersion++;
    $('paper-query').value = '';
    $('search-results').replaceChildren();
    $('note-dialog').close();
    reading.elapsed = 0;
    reading.tick = performance.now();
    reading.reminded = 0;
    reading.paused = false;
    resetCompanion();
    $('reading-clock').textContent = '00:00';
    $('companion-pause').textContent = '暂停计时';
    $('companion-question').value = '';
    $('companion-message').textContent = '我会记录你专心阅读的时间。也可以问我这篇论文里的问题。';
    setCompanion(false);
    reading.compareVersion++;
    reading.comparePdf = null;
    reading.compareLoading = false;
    translatedPdf.open(null);
    setCompareOpen(false);
    setReaderPane('info');
    setReaderTools(false);
    setChatDock(!paper.translation);
    setPaperTool('select');
    if (!paper.translation && reading.translationTask?.document === paper.id) setCompareOpen(true);
  }
  if (paper.translation && (replaced || reading.comparePdf?.job !== paper.translation) && !reading.compareLoading) loadComparePdf(paper.translation);
  $('paper-info-empty').hidden = true;
  $('paper-information').hidden = false;
  $('paper-info-title').textContent = paper.title;
  const fields = [['作者', paper.author || 'PDF 未提供'], ['页数', String(paper.pages)]];
  if (paper.doi) fields.push(['DOI', paper.doi]);
  $('paper-metadata').replaceChildren(...fields.flatMap(([label, value]) => [node('dt', label), node('dd', value)]));
  $('original-abstract').hidden = !paper.abstract;
  $('original-abstract-text').textContent = paper.abstract;
  $('paper-outline').hidden = !paper.outline.length;
  $('outline-links').replaceChildren(...paper.outline.map(item => button(`${item.title} · 第 ${item.page} 页`, () => goPage(item.page))));
  drawSummary();
  drawNotes();
  updateReadingTools();
  updateFullTranslation();
}

function recordReadingPosition(paper, page) {
  queueReadingUpdate('reading_position', paper.id, page);
}

function recordReadingOpen(paper) {
  queueReadingUpdate('reading_opened', paper.id);
}

function queueReadingUpdate(method, ...args) {
  reading.positionQueue = reading.positionQueue.catch(() => {}).then(() => call(method, ...args));
  reading.positionQueue.catch(error => console.error(problem(error)));
}

function setCompareOpen(open) {
  if (!open) useMarkStream(originalPdf);
  if (open && !reading.comparing) {
    setReaderTools(false);
  }
  reading.comparing = open;
  $('translated-card').hidden = !open;
  if (open) revealStudioContent($('translated-card'));
  $('reader-compare').setAttribute('aria-pressed', String(open));
  $('reader-layout').classList.toggle('comparing', open);
  syncReaderLayout();
  originalPdf.layout();
  translatedPdf.layout();
  if (pdfsLinked()) translatedPdf.jump(originalPdf.position());
  updateFullTranslation();
}

function updateFullTranslation() {
  const paper = state.paper;
  const active = reading.translationTask?.document === paper?.id ? reading.translationTask : null;
  const ready = Boolean(reading.comparePdf);
  $('reader-compare').textContent = ready || reading.comparing ? '双栏对照' : '全文翻译';
  $('reader-full-start').disabled = !paper || state.busy || reading.compareLoading;
  $('reader-full-start').hidden = Boolean(active);
  $('reader-full-open').hidden = !(reading.comparePdf?.job || (!ready && paper?.translation));
  $('compare-empty').hidden = ready;
  $('compare-import').textContent = ready ? '更换译文 PDF' : '选择译文 PDF';
  $('compare-import').disabled = reading.compareLoading || Boolean(active);
  $('compare-link').disabled = !ready;
  $('compare-zoom').disabled = !ready;
  if (ready) $('compare-page').textContent = `第 ${translatedPdf.position().page} 页`;
  else $('compare-page').textContent = '';
  $('compare-status').textContent = ready ? (pdfsLinked() ? '已联动原文与译文。' : '可独立滚动译文。') : '按页对照原文与译文。';
  $('reader-full-cancel').hidden = !active;
  $('reader-full-cancel').disabled = Boolean(active?.cancelled);
  $('reader-full-progress').hidden = !active;
  $('reader-full-progress').value = active?.percent ?? 0;
  const message = active ? `${active.percent}% · ${active.label}` : reading.compareLoading ? '正在打开译文 PDF…' : (
    reading.translationErrors.get(paper?.id) || '生成译文或选择已有译文 PDF。');
  $('reader-full-text').textContent = message;
}

async function loadComparePdf(job = '', filename = '') {
  const paper = state.paper;
  if (!paper) return;
  const token = ++reading.compareVersion;
  reading.compareLoading = true;
  setCompareOpen(true);
  try {
    const result = await call('reader_compare_pdf', paper.id, job, filename);
    if (token !== reading.compareVersion) return;
    reading.comparePdf = {...result, job};
    reading.translationErrors.delete(paper.id);
    const anchor = originalPdf.position();
    useMarkStream(originalPdf);
    translatedPdf.open(result, anchor.page);
    translatedPdf.jump(anchor);
    drawNotes();
    return true;
  } catch (error) {
    if (token !== reading.compareVersion) return;
    reading.translationErrors.set(paper.id, problem(error));
    if (reading.comparePdf) toast(problem(error), true);
    return false;
  } finally {
    if (token === reading.compareVersion) { reading.compareLoading = false; updateFullTranslation(); }
  }
}

async function startReaderTranslation() {
  if (state.busy || !state.paper) return;
  if (state.tested && needsSaving(state.tested)) {
    toast(`已测试 ${state.tested.model}，请先在模型设置中保存并使用。`, true);
    return;
  }
  const paper = state.paper;
  reading.translationErrors.delete(paper.id);
  reading.translationTask = {document:paper.id, path:paper.path, percent:0, label:'准备翻译'};
  state.autoTranslation = {opening:state.opening};
  updateProgress(0);
  setBusy(true);
  try { await call('start_translation', [paper.path], {pages:'', document:paper.id}); }
  catch (error) {
    reading.translationErrors.set(paper.id, problem(error));
    reading.translationTask = null;
    state.autoTranslation = null;
    setBusy(false);
  }
}

function readerJobEvent(kind, value) {
  const task = reading.translationTask;
  if (task && kind === 'progress' && !task.cancelled) {
    task.percent = Math.max(task.percent, Math.min(100, Math.round(value.percent)));
    task.label = value.label;
    updateFullTranslation();
  }
  const matchesSource = value?.source && state.paper?.path.toLowerCase() === value.source.toLowerCase();
  if (kind === 'result_ready' && value.whole) {
    if (matchesSource && state.view === 'reader') {
      state.paper.translation = value.id;
      loadComparePdf(value.id);
    } else if (value.autoCompare && state.autoTranslation) {
      const {opening} = state.autoTranslation;
      const canOpen = () => state.opening === opening && !document.querySelector('dialog[open]') && (
        ['translate', 'history'].includes(state.view) || (state.view === 'reader' && !state.paper));
      if (canOpen()) readTranslatedDocument({id:value.id, mono:true}, canOpen);
      else toast('译文已完成，可在任务历史中打开双栏对照。');
    }
  }
  if (kind === 'refresh' && value?.whole) {
    if (task?.path === value.source) {
      if (value.status !== '已完成' || !value.mono) {
        reading.translationErrors.set(task.document, value.status === '已取消' ? '翻译已取消。' : value.error || '翻译未完成，可以重试或检查模型连接。');
      }
      reading.translationTask = null;
      updateFullTranslation();
    }
  }
  if (kind === 'batch_done' && reading.translationTask) {
    reading.translationErrors.set(task.document, value[0] === '已取消' ? '翻译已取消。' : '翻译未完成，可以重试或检查模型连接。');
    reading.translationTask = null;
    updateFullTranslation();
  }
}

function drawSummary() {
  const summary = reading.summary;
  $('brief-actions').hidden = !summary;
  $('paper-summarize').textContent = summary ? '重新生成' : '生成摘要';
  if (!summary) {
    $('summary-text').replaceChildren(node('p', '从研究问题、方法、发现和局限整理，并链接原文页码。'));
    return;
  }
  $('summary-text').replaceChildren();
  renderBody($('summary-text'), summary.text, summary.pages);
  $('summary-text').append(node('p', `${summary.model || 'AI 生成'} · ${summary.truncated ? '摘要达到生成上限' : '可对照引用核实'}`, 'compact'));
}

async function generateSummary() {
  const paper = state.paper;
  if (!paper || reading.summarizing.has(paper.id)) return;
  reading.summarizing.add(paper.id);
  updateReadingTools();
  $('summary-text').textContent = '正在整理原文与页码引用…';
  try {
    const summary = await call('summarize_document', paper.id);
    if (state.paper?.id !== paper.id) return;
    reading.summary = summary;
    drawSummary();
  } catch (error) {
    if (state.paper?.id !== paper.id) return;
    drawSummary();
    $('summary-text').append(node('p', problem(error), 'compact'));
  } finally {
    reading.summarizing.delete(paper.id);
    updateReadingTools();
  }
}

async function searchReadingPaper() {
  const paper = state.paper;
  const query = $('paper-query').value.trim();
  const target = $('search-results');
  const request = ++reading.searchVersion;
  if (!paper || !query) { target.replaceChildren(); return; }
  target.replaceChildren(node('p', '正在查找…'));
  try {
    const matches = await call('search_document', paper.id, query);
    if (request !== reading.searchVersion) return;
    target.replaceChildren(...matches.map(result => {
      const hit = button(null, () => goPage(result.page));
      hit.className = 'find-result';
      hit.append(node('strong', `第 ${result.page} 页`), result.before, node('mark', result.match), result.after);
      return hit;
    }));
    if (!matches.length) target.append(node('p', '在可读文字中未找到匹配。扫描页可先识别文字。'));
    else if (matches.length === 30) target.prepend(node('p', '显示前 30 条结果。'));
  } catch (error) { if (request === reading.searchVersion) target.textContent = problem(error); }
}

function closeFollowTranslation() {
  reading.followPage = false;
  $('follow-translation').hidden = true;
}

function placeFollowTranslation() {
  const panel = $('follow-translation');
  const slot = markSlot();
  if (!reading.followPage || state.view !== 'reader' || !state.range || !slot?.result) return;
  const [left, top, right, bottom] = slot.result.words[state.range[1]];
  const image = slot.image.getBoundingClientRect();
  const visible = slot.stream.scroll.getBoundingClientRect();
  const bottomY = image.top + bottom * image.height;
  const topY = image.top + top * image.height;
  const anchorX = image.left + left * image.width;
  panel.hidden = bottomY < visible.top || topY > visible.bottom || anchorX < visible.left || anchorX > visible.right;
  if (panel.hidden) return;
  const width = panel.offsetWidth;
  const height = panel.offsetHeight;
  const toRight = image.left + right * image.width + 11;
  const x = toRight + width <= visible.right ? toRight : Math.min(window.innerWidth-width-12, Math.max(12, anchorX));
  let below = bottomY + 10;
  const toolbar = $('annotation-float');
  if (!toolbar.hidden) {
    const tools = toolbar.getBoundingClientRect();
    if (tools.top <= below && tools.bottom > below && tools.left < x + width && tools.right > x) below = tools.bottom + 6;
  }
  const y = below + height < window.innerHeight - 12 ? below : Math.max(12, topY-height-10);
  panel.style.left = `${x}px`;
  panel.style.top = `${y}px`;
}

function updateFollowResult(text, copyable=false) {
  $('follow-result').textContent = text;
  $('follow-copy').disabled = !copyable;
  placeFollowTranslation();
}

function receiveReaderSelection() {
  if (reading.tool === 'highlight') return saveTextMark();
  annotation.selectionMenu = true;
  renderAnnotationTools();
  if (reading.options.follow && markStream().original) return translateReaderSelection();
}

function translateReaderSelection() {
  reading.followPage = true;
  return translateWords();
}

async function setImmersive(enabled) {
  if (reading.fullscreenPending || enabled === reading.immersive || (enabled && !state.paper)) return;
  reading.fullscreenPending = true;
  try {
    reading.immersive = await call('immersive_reading', enabled);
    document.body.classList.toggle('immersive', reading.immersive);
    $('reader-focus').setAttribute('aria-pressed', String(reading.immersive));
    $('immersive-actions').hidden = !reading.immersive;
    if (reading.immersive) dismissReleaseBubble();
    else positionReleaseBubble();
    if (reading.immersive) {
      setPaperTool('select');
      $('paper-scroll').focus({preventScroll:true});
    }
  } finally { reading.fullscreenPending = false; }
}

function askFromReader(text) {
  if (!text || state.asking) return;
  if (state.view !== 'reader') show('reader');
  setChatDock(true, true);
  $('chat-input').value = text;
  updateComposer();
  $('chat-input').focus();
  return sendQuestion();
}

function initReadingUi() {
  initReaderLayout();
  bind('appearance-open', 'click', event => openStudioDialog($('appearance-dialog'), event.currentTarget));
  bind('immersive-appearance', 'click', event => openStudioDialog($('appearance-dialog'), event.currentTarget));
  for (const tile of all('[data-theme-choice]')) tile.addEventListener('click', () => changeReadingPreference('theme', tile.dataset.themeChoice).catch(error => toast(problem(error),true)));
  bind('color-accessible','change',event => changeReadingPreference('color', event.target.checked ? 'accessible' : 'standard'));
  bind('companion-enabled','change',event => changeReadingPreference('companion', event.target.checked));
  bind('statusbar-visible','change',event => changeReadingPreference('statusbar', event.target.checked));
  bind('resume-reading','change',event => changeReadingPreference('resume_reading', event.target.checked));
  bind('reading-reminder','change',event => changeReadingPreference('minutes', Number(event.target.value)));
  bind('follow-toggle','click',async () => {
    await changeReadingPreference('follow', !reading.options.follow);
    if (reading.options.follow) toast('跟随翻译已开启。拖选文字后会自动调用当前模型。');
  });
  bind('follow-close','click',closeFollowTranslation);
  bind('follow-copy','click',async () => { await navigator.clipboard.writeText($('follow-result').textContent); toast('已复制译文。'); });
  bind('follow-note','click',() => { closeFollowTranslation(); startNote(null,true); });
  initCatalogUi();
  initAnnotationUi();
  bind('reader-tools','click',() => setReaderTools(!reading.tools));
  bind('reader-compare','click',() => setCompareOpen(!reading.comparing));
  bind('compare-import','click',async () => {
    const paper = state.paper;
    const files = await call('select_files', false);
    if (files.length && state.paper === paper) await loadComparePdf('', files[0].path);
  });
  bind('reader-full-start','click',startReaderTranslation);
  bind('reader-full-open','click',() => openJob(reading.comparePdf?.job || state.paper.translation, 'mono'));
  bind('reader-full-cancel','click',async () => {
    if (!reading.translationTask) return;
    reading.translationTask.cancelled = true;
    reading.translationTask.label = '正在取消';
    updateFullTranslation();
    await call('cancel_translation');
  });
  bind('paper-scroll','keydown',event => {
    if (event.key === 'ArrowRight') goPage(state.page+1);
    if (event.key === 'ArrowLeft') goPage(state.page-1);
  });
  bind('reader-focus','click',() => setImmersive(true));
  bind('immersive-exit','click',() => setImmersive(false));
  bind('reader-chat','click',() => setChatDock(!reading.docked, !reading.docked));
  bind('dock-close','click',() => setChatDock(false));
  for (const pane of readerPanes) {
    bind(`reader-tab-${pane}`,'click',() => setReaderPane(pane));
    $(`reader-tab-${pane}`).addEventListener('keydown',event => {
      const direction = {ArrowLeft:-1, ArrowRight:1}[event.key];
      if (!direction) return;
      event.preventDefault();
      setReaderPane(readerPanes[(readerPanes.length + readerPanes.indexOf(pane) + direction) % readerPanes.length], true);
    });
  }
  bind('paper-search','submit',event => { event.preventDefault(); return searchReadingPaper(); });
  bind('paper-summarize','click',generateSummary);
  bind('brief-question','click',() => askFromReader('请定位支持主要结论的实验或图表，指出作者用了哪些对照，并附原文页码。'));
  initReadingCompanion();
  document.addEventListener('pointerdown',event => {
    if (!event.target.closest('#companion')) setCompanion(false);
    if (reading.followPage && !event.target.closest('#follow-translation, #annotation-float, #original-pages, #note-dialog')) closeFollowTranslation();
    if ((annotation.selected || annotation.selectionMenu) && !event.target.closest('#annotation-float, #original-pages, #compare-pages, #follow-translation, #note-dialog, #page-comment, #compare-comment')) closeAnnotationTools();
  });
  document.addEventListener('keydown',event => {
    if (state.view !== 'reader' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
    if (!event.target.closest?.('input, textarea, select, [contenteditable=true]')) {
      const key = event.key.toLowerCase();
      if (event.ctrlKey && ['z', 'y'].includes(key)) {
        event.preventDefault();
        Promise.resolve(replayMarkEdit(key === 'y' || event.shiftKey)).catch(error => toast(problem(error), true));
        return;
      }
      if (key === 'delete' && annotation.selected) {
        event.preventDefault();
        deleteMark(annotation.selected.kind, annotation.selected.id)?.catch(error => toast(problem(error), true));
        return;
      }
    }
    if (event.ctrlKey && event.key.toLowerCase() === 'f' && state.paper && !reading.immersive) {
      event.preventDefault();
      setReaderTools(true);
      setReaderPane('find');
      $('paper-query').focus();
      return;
    }
    if (event.key === 'Escape' && reading.followPage) { closeFollowTranslation(); return; }
    if (event.key === 'Escape' && (annotation.selectionMenu || annotation.selected)) { clearSelection(); return; }
    if (event.key === 'Escape' && !$('companion-panel').hidden) { setCompanion(false); return; }
    if (event.key === 'Escape' && !$('companion-bubble').hidden) { dismissCompanionBubble(); return; }
    if (event.key === 'Escape' && !$('release-bubble').hidden) { dismissReleaseBubble(); return; }
    if (event.key === 'F11' || (event.key === 'Escape' && reading.immersive)) {
      event.preventDefault();
      setImmersive(!reading.immersive).catch(error => toast(problem(error), true));
    }
  });
  setInterval(tickReading, 1000);
}
