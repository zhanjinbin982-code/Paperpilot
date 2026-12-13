'use strict';

const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const names = {translate:'批量翻译', reader:'论文阅读', library:'文献库', history:'任务历史', glossary:'术语与提示词', settings:'模型设置', help:'使用帮助'};
const state = {view:'reader', files:[], jobs:[], busy:false, progress:0, paper:null, page:1, render:null, opening:0,
  anchor:null, range:null, index:0, quote:null, attach:false, turns:[], asking:false, answerRequest:null,
  modelState:null, draft:null, drafts:{}, tested:null, modelRevision:0, modelCatalog:null, reasoningRevision:0,
  autoTranslation:null, tooltip:null, initialized:false};

let sidebarSave = Promise.resolve();
let guideStep = 0;
let firstGuide = false;
let releaseBubbleTimer;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(label, action, modifier='') {
  const element = node('button', label, `button ${modifier}`);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

const call = (method, ...args) => window.pywebview.api[method](...args);
const problem = error => error?.message || String(error);

function toast(message, error=false) {
  clearTimeout(state.tooltip);
  $('toast').textContent = message;
  $('toast').classList.toggle('error', error);
  $('toast').hidden = false;
  state.tooltip = setTimeout(() => { $('toast').hidden = true; }, error ? 6000 : 2800);
}

function bind(id, event, action) {
  $(id).addEventListener(event, (...args) => {
    try { Promise.resolve(action(...args)).catch(error => toast(problem(error), true)); }
    catch (error) { toast(problem(error), true); }
  });
}

function show(view) {
  const changed = state.view !== view;
  const previous = document.querySelector('.nav-group .selected');
  state.view = view;
  document.body.classList.toggle('viewing-paper', view === 'reader');
  for (const name of Object.keys(names)) $(`view-${name}`).hidden = name !== view;
  for (const tab of all('[data-view]')) {
    const selected = tab.dataset.view === view;
    tab.classList.toggle('selected', selected);
    if (selected) tab.setAttribute('aria-current', 'page'); else tab.removeAttribute('aria-current');
  }
  $('breadcrumb').textContent = names[view];
  if (changed) {
    animateWorkspace($(`view-${view}`));
    const current = document.querySelector('.nav-group .selected');
    if (previous && current && !studioReduceMotion.matches) {
      const delta = previous.getBoundingClientRect().top - current.getBoundingClientRect().top;
      const lens = node('span', null, 'nav-lens');
      current.append(lens);
      const slide = lens.animate([{transform:'translateY(' + delta + 'px)', opacity:.45}, {transform:'translateY(0)', opacity:1}],
        {duration:310, easing:studioMotionCurve});
      slide.finished.finally(() => lens.remove());
    }
  }
  if (view !== 'reader') {
    closeFollowTranslation();
    closeAnnotationTools();
    setCompanion(false);
    dismissCompanionBubble();
    if (reading.immersive) setImmersive(false).catch(error => toast(problem(error), true));
  }
  syncChatDock();
  if (view === 'reader' && state.paper) { originalPdf.layout(); translatedPdf.layout(); }
  if (view === 'history') refreshHistory();
  if (view === 'library') refreshReadingLibrary();
  if (view === 'glossary' && !$('glossary').value) call('glossary').then(text => { $('glossary').value = text; }).catch(error => toast(problem(error), true));
}

function setSidebar(open) {
  const toggle = $('sidebar-toggle');
  const label = open ? '收起侧栏' : '展开侧栏';
  $('app-sidebar').hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-label', label);
  toggle.title = label;
}

function showGuideStep(step, focus=false) {
  const panels = all('[data-guide-panel]');
  guideStep = Math.min(panels.length - 1, Math.max(0, step));
  for (const panel of panels) panel.hidden = Number(panel.dataset.guidePanel) !== guideStep;
  for (const button of all('[data-guide-step]')) {
    if (Number(button.dataset.guideStep) === guideStep) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  }
  $('guide-back').hidden = guideStep === 0;
  $('guide-next').textContent = guideStep === panels.length - 1 ? '开始阅读' : '下一步 →';
  $('guide-content').scrollTop = 0;
  if (focus) panels[guideStep].querySelector('h3').focus({preventScroll:true});
}

function openGuide(first=false) {
  firstGuide = first;
  $('guide-dismiss').textContent = first ? '跳过引导' : '关闭引导';
  showGuideStep(0);
  $('onboarding').showModal();
  showGuideStep(0, true);
}

function closeGuide(destination) {
  const seen = firstGuide;
  firstGuide = false;
  $('onboarding').close();
  if (destination) {
    show(destination);
    $(destination === 'settings' ? 'endpoint' : 'reader-open').focus();
  }
  if (seen) return Promise.all([call('reading_preference', 'onboarding_seen', true), markReleaseSeen()]);
}

async function markReleaseSeen() {
  const release = state.modelState?.release;
  if (release?.unread) {
    await call('acknowledge_release');
    release.unread = false;
    $('release-unread').hidden = true;
  }
}

function placeGlassBubble(bubble, anchor, obstacle) {
  const rect = anchor.getBoundingClientRect();
  const center = rect.left + rect.width / 2;
  const width = bubble.offsetWidth;
  const left = Math.max(12, Math.min(window.innerWidth - width - 12, center - width + 40));
  let top = rect.bottom + 10;
  let separated = false;
  if (obstacle && !obstacle.hidden && obstacle.offsetWidth > 0) {
    const other = obstacle.getBoundingClientRect();
    separated = left < other.right + 8 && left + width > other.left - 8 &&
      top < other.bottom + 8 && top + bubble.offsetHeight > other.top - 8;
    if (separated) top = other.bottom + 10;
  }
  bubble.style.left = left + 'px';
  bubble.style.top = top + 'px';
  bubble.style.setProperty('--bubble-pointer', Math.max(18, Math.min(width - 18, center - left)) + 'px');
  bubble.classList.toggle('bubble-separated', separated);
}

function positionReleaseBubble() {
  const bubble = $('release-bubble');
  if (!bubble.hidden) placeGlassBubble(bubble, $('release-open'));
  positionCompanionBubble();
}

function dismissReleaseBubble() {
  clearTimeout(releaseBubbleTimer);
  $('release-bubble').hidden = true;
  positionCompanionBubble();
}

function closeReleaseLater() {
  const bubble = $('release-bubble');
  if (bubble.matches(':hover, :focus-within')) releaseBubbleTimer = setTimeout(closeReleaseLater, 4000);
  else dismissReleaseBubble();
}

function showReleaseBubble() {
  const release = state.modelState?.release;
  if (!release?.unread || !release.changes.length) return;
  $('release-bubble-title').textContent = 'Paperpilot 已更新到 ' + release.version;
  $('release-bubble-message').textContent = release.changes[0];
  $('release-bubble').hidden = false;
  positionReleaseBubble();
  clearTimeout(releaseBubbleTimer);
  releaseBubbleTimer = setTimeout(closeReleaseLater, 22000);
  return markReleaseSeen();
}

function openRelease(event) {
  const release = state.modelState?.release;
  if (!release || $('release-dialog').open) return;
  const source = event?.currentTarget?.getBoundingClientRect();
  dismissReleaseBubble();
  $('release-version').textContent = `Paperpilot ${release.version}`;
  $('release-changes').replaceChildren(...release.changes.map(change => node('li', change)));
  openStudioDialog($('release-dialog'), source);
  return markReleaseSeen();
}

function compactSize(bytes) { return bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`; }

async function selectPdf(multiple=false) {
  const files = await call('select_files', multiple);
  if (!files.length) return;
  if (!multiple) { await openPaper(files[0].path); return; }
  for (const file of files) if (!state.files.some(item => item.path === file.path)) state.files.push(file);
  updateFiles();
}

function updateFiles() {
  $('empty-files').hidden = Boolean(state.files.length);
  $('file-list').hidden = !state.files.length;
  $('preview-pdf').disabled = !state.files.length;
  $('start-job').disabled = state.busy || !state.files.length;
  $('file-list').replaceChildren(...state.files.map(file => {
    const row = node('div', null, 'file-row');
    const info = node('div');
    const title = node('strong', file.name);
    title.title = file.name;
    info.append(title, node('small', compactSize(file.size)));
    row.append(node('span', '▤', 'file-mark'), info,
      button('阅读', async () => { try { show('reader'); await openPaper(file.path); } catch (error) { toast(problem(error), true); } }),
      button('移除', () => { state.files = state.files.filter(item => item.path !== file.path); updateFiles(); }, 'quiet'));
    return row;
  }));
}

function translateOptions() {
  return {pages:$('page-spec').value};
}

function setBusy(busy) {
  state.busy = busy;
  $('start-job').disabled = busy || !state.files.length;
  $('cancel-job').hidden = !busy;
  $('cancel-job').disabled = false;
  updateFullTranslation();
}

function updateProgress(percent) {
  state.progress = Math.max(0, Math.min(100, Math.round(percent)));
  $('job-progress').style.width = `${state.progress}%`;
  $('job-percent').textContent = `${state.progress}%`;
}

async function startTranslation() {
  if (state.busy || !state.files.length) return;
  if (state.tested && needsSaving(state.tested)) {
    show('settings');
    setModelStatus(`已测试 ${state.tested.model}，请先保存并使用。`);
    return;
  }
  setBusy(true);
  state.autoTranslation = state.files.length === 1 ? {opening:state.opening} : null;
  updateProgress(0);
  $('job-title').textContent = '准备任务';
  $('job-status').textContent = '正在检查模型和翻译范围…';
  try { await call('start_translation', state.files.map(file => file.path), translateOptions()); }
  catch (error) { state.autoTranslation = null; setBusy(false); $('job-title').textContent = '翻译未启动'; $('job-status').textContent = problem(error); toast(problem(error), true); }
}

function jobEvent(event) {
  const {kind, value} = event;
  readerJobEvent(kind, value);
  if (kind === 'job_start') { $('job-title').textContent = value; $('job-status').textContent = '正在读取 PDF'; updateProgress(0); }
  else if (kind === 'progress') { updateProgress(Math.max(state.progress, value.percent)); $('job-status').textContent = value.label; }
  else if (kind === 'batch_done') { state.autoTranslation = null; $('job-title').textContent = value[0]; $('job-status').textContent = value[1]; setBusy(false); refreshHistory(); }
  else if (kind === 'result_ready' || kind === 'refresh') refreshHistory();
}

let polling = false;
async function pollJobs() {
  if (polling) return;
  polling = true;
  try { (await call('events')).forEach(jobEvent); } catch (error) { console.error(problem(error)); }
  finally { polling = false; }
}

function openJob(job, kind) { call('open_result', job, kind).catch(error => toast(problem(error), true)); }

async function refreshHistory() {
  try {
    state.jobs = await call('history');
    const render = (list, compact) => list.length ? node('div', null, 'history-rows') : node('p', '还没有翻译记录。');
    const recent = render(state.jobs.slice(0, 3), true);
    const allJobs = render(state.jobs, false);
    function jobRow(job, compact) {
      const item = node('div', null, 'job-row');
      const info = node('div');
      const title = node('strong', job.source);
      title.title = job.source;
      info.append(title, node('small', compact ? job.model : [job.model, job.time.replace('T', ' ')].filter(Boolean).join('  ·  ')));
      const status = node('span', job.status, `tag${job.status === '失败' ? ' error' : ''}`);
      const tools = node('div', null, 'actions');
      if (job.path && !job.dual && ['失败','已取消','运行中'].includes(job.status)) {
        tools.append(button('重试', safeCatalogOpen(() => retryJob(job)), 'quiet'));
        if (job.error) info.append(node('small', job.error));
      }
      if (job.dual) tools.append(button('双语 PDF', () => openJob(job.id, 'dual')));
      if (job.dual || job.mono) tools.append(button('阅读译文', () => readTranslatedDocument(job)));
      if (!compact && job.mono) tools.append(button('中文 PDF', () => openJob(job.id, 'mono')));
      if (!compact && job.extraction) tools.append(button('提取', () => openJob(job.id, 'extraction'), 'quiet'));
      if (!compact && job.audit) tools.append(button('抽查', () => openJob(job.id, 'audit'), 'quiet'));
      if (!compact || !job.dual) tools.append(button('目录', () => openJob(job.id, 'folder'), 'quiet'));
      item.append(info, status, tools);
      return item;
    }
    recent.append(...state.jobs.slice(0, 3).map(job => jobRow(job, true)));
    allJobs.append(...state.jobs.map(job => jobRow(job, false)));
    $('recent-jobs').replaceChildren(recent);
    $('history-list').replaceChildren(allJobs);
  } catch (error) { toast(problem(error), true); }
}

let previewRows = [];
function displayPreview() {
  const row = previewRows[$('preview-page').selectedIndex];
  $('preview-text').textContent = row ? (row[2] || '本页无可提取文字。') : '';
}

async function previewPdf() {
  if (!state.files.length) return;
  $('preview-pdf').disabled = true;
  try {
    previewRows = await call('preview_pdf', state.files[0].path, $('page-spec').value, $('ocr').checked);
    $('preview-page').replaceChildren(...previewRows.map(([page, label]) => node('option', `第 ${page} 页 · ${label}`)));
    displayPreview();
    $('preview-dialog').showModal();
  } finally { $('preview-pdf').disabled = !state.files.length; }
}

async function openPaper(path, translation='', expectedDocument='') {
  const request = ++state.opening;
  await reading.positionQueue.catch(() => {});
  const metadata = await call('open_paper', path, expectedDocument);
  if (request !== state.opening) return false;
  if (translation) metadata.translation = translation;
  const replaced = state.paper?.id !== metadata.id || state.paper?.path !== metadata.path;
  if (replaced && state.paper) rememberDraft();
  state.paper = metadata;
  registerTab(metadata);
  document.body.classList.remove('welcome');
  if (replaced) {
    clearSelection();
    state.page = Math.max(1, Math.min(metadata.reading.page, metadata.pages));
    state.render = null;
    $('paper-empty').hidden = true;
    originalPdf.open(metadata, state.page);
    restoreChat(metadata);
  }
  $('sidebar-paper').textContent = metadata.name;
  $('sidebar-paper').title = metadata.name;
  $('reader-heading').textContent = metadata.title;
  $('reader-heading').title = metadata.title;
  $('reader-title').textContent = `${metadata.pages} 页${metadata.author ? ` · ${metadata.author}` : ''}`;
  $('page-total').textContent = `/ ${metadata.pages}`;
  $('page-number').max = metadata.pages;
  openReadingDetails(metadata, replaced);
  updateReaderButtons();
  updateComposer();
  recordReadingOpen(metadata);
  if (state.view === 'reader') await requestPage();
  return request === state.opening;
}

async function restoreReading() {
  const request = state.opening;
  const paper = await call('last_paper');
  if (!paper || state.opening !== request || state.view !== 'reader') return;
  try { await openPaper(paper.path, '', paper.id); }
  catch (error) {
    if (state.opening !== request + 1 || state.view !== 'reader' || state.paper) return;
    catalog.selection = paper.id;
    show('library');
    toast('上次阅读的 PDF 已移动或无法打开。可重新导入文件，继续阅读。', true);
  }
}

function updateReaderButtons() {
  $('page-number').value = state.page;
  $('page-prev').disabled = !state.paper || state.page <= 1;
  $('page-next').disabled = !state.paper || state.page >= state.paper.pages;
  $('page-ocr').disabled = !state.paper;
  $('page-zoom').disabled = !state.paper;
  $('ask-selection').disabled = !state.paper || !$('selection-text').value.trim();
  $('translate-selection').disabled = !$('selection-text').value.trim();
  updateReadingTools();
}

async function requestPage(recognize=false) {
  if (!originalPdf.active) return;
  const slot = originalPdf.active;
  if (recognize) {
    clearSelection();
    $('page-ocr').disabled = true;
    $('reader-status').textContent = '正在本地识别页文字…';
  }
  originalPdf.layout();
  await originalPdf.render(slot, recognize);
  if (recognize && slot === originalPdf.active) updateReaderButtons();
}

function goPage(number) {
  if (!state.paper) return;
  const target = Math.max(1, Math.min(state.paper.pages, Math.trunc(Number(number)) || state.page));
  return navigatePdfs(target);
}

function nearest(event, mustNear) {
  const slot = markSlot();
  if (!slot?.result?.words.length) return null;
  const bounds = slot.image.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return null;
  const x = (event.clientX - bounds.left) / bounds.width;
  const y = (event.clientY - bounds.top) / bounds.height;
  let best = -1;
  let score = Infinity;
  slot.result.words.forEach(([a,b,c,d], index) => {
    const dx = Math.max(a-x, x-c, 0) * bounds.width;
    const dy = Math.max(b-y, y-d, 0) * bounds.height;
    const distance = dx*dx+4*dy*dy;
    if (distance < score) { best = index; score = distance; }
  });
  return mustNear && score > 100 ? null : best;
}

function paintSelection() {
  const slot = markSlot();
  const overlay = slot?.selection;
  if (!overlay) return;
  overlay.replaceChildren();
  if (!state.range || !slot.result) return;
  const [start,end] = state.range;
  const parts = document.createDocumentFragment();
  for (const [x0,y0,x1,y1] of slot.result.words.slice(start, Math.min(end+1,start+2400))) {
    const box = node('span', null, 'highlight');
    box.style.left = `${x0*100}%`; box.style.top = `${y0*100}%`;
    box.style.width = `${(x1-x0)*100}%`; box.style.height = `${(y1-y0)*100}%`;
    parts.append(box);
  }
  overlay.append(parts);
}

function clearSelection() {
  state.range = null;
  state.anchor = null;
  reading.stroke = null;
  state.index++;
  closeFollowTranslation();
  closeAnnotationTools();
  $('selection-text').value = '';
  $('selection-result').textContent = '译文会显示在这里。';
  $('copy-selection').disabled = true;
  paintSelection();
  paintInk();
  updateReaderButtons();
}

function moveSelection(event) {
  if (state.anchor === null) return;
  const hit = nearest(event, false);
  if (hit === null) return;
  state.range = [Math.min(hit,state.anchor), Math.max(hit,state.anchor)];
  paintSelection();
}

async function translateWords() {
  const text = $('selection-text').value.trim();
  if (!text) return;
  const token = ++state.index;
  $('translate-selection').disabled = true;
  $('selection-result').textContent = '正在翻译选区…';
  if (reading.followPage) updateFollowResult('正在翻译选区…');
  try {
    const result = await call('translate_selection', text);
    if (token !== state.index) return;
    $('selection-result').textContent = result.text + (result.truncated ? '\n\n译文达到生成上限。' : '');
    $('copy-selection').disabled = false;
    if (reading.followPage) updateFollowResult($('selection-result').textContent, true);
  } catch (error) {
    if (token === state.index) {
      $('selection-result').textContent = problem(error);
      if (reading.followPage) updateFollowResult(problem(error));
    }
  }
  finally { if (token === state.index) updateReaderButtons(); }
}

function values() { return {provider:state.draft, endpoint:$('endpoint').value.trim(), model:$('model').value.trim()}; }
function setModelStatus(text) { $('model-status').textContent = text; }
function needsSaving(profile) {
  const selected = state.modelState.selected;
  const settings = state.modelState.profiles[selected];
  return selected !== profile.provider || settings.endpoint !== profile.endpoint || settings.model !== profile.model || Boolean($('api-key').value.trim());
}

function renderModelState(data, preserveDraft=false) {
  state.modelState = data;
  $('release-unread').hidden = !data.release?.unread;
  const selected = data.selected;
  $('active-model-name').textContent = `${data.presets[selected].label} / ${data.profiles[selected].model}`;
  if (!preserveDraft) state.drafts = Object.fromEntries(Object.entries(data.profiles).map(([name,value]) => [name, {...value}]));
  $('providers').replaceChildren(...Object.entries(data.presets).map(([name,preset]) => {
    const entry = node('button', preset.label);
    entry.dataset.provider = name;
    entry.addEventListener('click', () => { state.drafts[state.draft] = values(); selectProvider(name); });
    return entry;
  }));
  selectProvider(selected);
  refreshReasoning();
}

async function refreshReasoning() {
  const revision = ++state.reasoningRevision;
  const select = $('chat-effort');
  select.replaceChildren(new Option('模型默认', 'default'));
  select.disabled = true;
  const normalTitle = '问答推理强度。较高强度可能更慢，并消耗更多模型额度。';
  try {
    const options = await call('chat_reasoning');
    if (revision !== state.reasoningRevision) return;
    const labels = {off:'快速', low:'轻度', medium:'标准', high:'深度'};
    const levels = Object.keys(labels).filter(level => level in options);
    if (!levels.length) { select.title = '当前模型未提供可调推理强度。'; return; }
    select.replaceChildren(...levels.map(level => new Option(options[level] || labels[level], level)));
    select.value = levels.includes(state.modelState.reading.qa_reasoning) ? state.modelState.reading.qa_reasoning : levels[0];
    select.title = normalTitle;
    select.disabled = false;
  } catch (error) {
    if (revision === state.reasoningRevision) select.title = '暂时无法读取模型的推理能力。';
  }
}

function renderModelOptions() {
  const {provider, endpoint, model} = values();
  const catalog = state.modelCatalog;
  const live = catalog?.provider === provider && catalog.endpoint === endpoint ? catalog.items : [];
  const suggested = state.modelState.presets[provider].models;
  const choices = [...new Set([...live, ...suggested, state.modelState.profiles[provider].model, model].filter(Boolean))];
  const hint = choices.length ? '选择候选模型' : '可刷新列表或手动输入';
  const list = $('model-list');
  list.replaceChildren(new Option(hint, ''), ...choices.map(name => new Option(name, name)));
  list.value = model && choices.includes(model) ? model : '';
  list.disabled = !choices.length;
  if (live.length) $('model-list-status').textContent = `服务返回 ${live.length} 个模型。`;
  else $('model-list-status').textContent = provider === 'ollama' ? '推荐模型需先下载。刷新可查看已安装的模型。' :
    choices.length ? '推荐列表仅供选择。调用权限及额度以模型服务为准。' : '可用服务没有推荐项时，可直接输入模型名称。';
}

async function refreshModelOptions() {
  const profile = values();
  const revision = state.modelRevision;
  $('refresh-model-list').disabled = true;
  $('model-list-status').textContent = '正在读取模型目录…';
  try {
    const items = await call('discover_models', profile, $('api-key').value);
    if (revision !== state.modelRevision) return;
    state.modelCatalog = {...profile, items};
    renderModelOptions();
    if (!items.length) $('model-list-status').textContent = profile.provider === 'ollama' ? 'Ollama 暂无已安装模型。' : '服务未返回模型。可手动输入。';
  } catch (error) {
    if (revision === state.modelRevision) $('model-list-status').textContent = `${problem(error)} 仍可手动输入模型名称。`;
  } finally { $('refresh-model-list').disabled = false; }
}

function selectProvider(provider) {
  state.draft = provider;
  const item = state.modelState.presets[provider];
  const config = state.drafts[provider];
  $('provider-name').textContent = item.label;
  $('provider-hint').textContent = item.hint;
  $('provider-active').textContent = provider === state.modelState.selected ? '当前服务' : '替换服务';
  $('endpoint').value = config.endpoint;
  $('model').value = config.model;
  $('api-key').value = '';
  $('api-key').type = 'password';
  $('reveal-key').checked = false;
  $('remember-key').checked = state.modelState.remember;
  $('remember-key').disabled = !state.modelState.remember;
  $('api-settings').hidden = provider === 'ollama';
  state.modelCatalog = null;
  for (const choice of all('#providers button')) choice.classList.toggle('selected', choice.dataset.provider === provider);
  draftChanged();
}

function draftChanged() {
  state.modelRevision++;
  state.tested = null;
  setModelStatus('保存后将应用到各工作区。');
  const profile = values();
  renderModelOptions();
  const revision = state.modelRevision;
  $('clear-key').hidden = true;
  $('api-key').placeholder = '输入你的密钥';
  if (profile.provider === 'ollama' || !profile.endpoint || !profile.model) return;
  call('saved_key', profile).then(saved => {
    if (state.modelRevision !== revision) return;
    $('clear-key').hidden = !saved;
    $('api-key').placeholder = saved ? '已加密保存 · 留空继续使用' : '输入你的密钥';
  }).catch(() => {});
}

async function testModel() {
  const current = state.modelRevision;
  $('test-model').disabled = true;
  setModelStatus('正在测试…');
  try {
    const result = await call('test_model',values(),$('api-key').value);
    if (current !== state.modelRevision) return;
    state.tested = result;
    setModelStatus(needsSaving(result) ? '连接成功。点击「保存并使用」切换到此模型。' : '连接成功。当前模型可用。');
  } catch (error) { if (current === state.modelRevision) setModelStatus(problem(error)); }
  finally { $('test-model').disabled = false; }
}

for (const tab of all('[data-view]')) tab.addEventListener('click', () => show(tab.dataset.view));
for (const link of all('[data-go]')) link.addEventListener('click', () => show(link.dataset.go));
for (const link of all('[data-help-link]')) {
  link.addEventListener('click', () => call('open_help_link', link.dataset.helpLink).catch(error => toast(problem(error), true)));
}
for (const link of all('[data-action="paper-open"]')) link.addEventListener('click', () => selectPdf().catch(error => toast(problem(error),true)));
bind('active-model','click',()=>show('settings'));
bind('sidebar-toggle','click',() => {
  const open = $('app-sidebar').hidden;
  setSidebar(open);
  sidebarSave = sidebarSave.catch(() => {}).then(() => call('reading_preference', 'sidebar_open', open));
  return sidebarSave;
});
bind('onboarding-replay','click',()=>openGuide());
bind('release-open','click',openRelease);
bind('help-release','click',openRelease);
bind('release-bubble-details','click',openRelease);
bind('release-bubble-close','click',dismissReleaseBubble);
window.addEventListener('resize', positionReleaseBubble);
for (const step of all('[data-guide-step]')) step.addEventListener('click', () => showGuideStep(Number(step.dataset.guideStep), true));
bind('guide-back','click',() => showGuideStep(guideStep - 1, true));
bind('guide-next','click',() => guideStep === all('[data-guide-panel]').length - 1 ? closeGuide('reader') : showGuideStep(guideStep + 1, true));
bind('guide-dismiss','click',() => closeGuide());
bind('guide-go-settings','click',() => closeGuide('settings'));
bind('guide-practice','click',async () => {
  const path = await call('guide_practice_path');
  await closeGuide('reader');
  await openPaper(path);
});
bind('guide-open-pdf','click',async () => { await closeGuide('reader'); await selectPdf(); });
bind('onboarding','cancel',event => { event.preventDefault(); return closeGuide(); });
bind('open-sidebar-paper','click',() => { show('reader'); if (!state.paper) return selectPdf(); });
bind('pick-files','click',()=>selectPdf(true));
bind('empty-files','click',()=>selectPdf(true));
bind('start-job','click',startTranslation);
bind('cancel-job','click',async()=>{ $('cancel-job').disabled=true; await call('cancel_translation'); });
bind('preview-pdf','click',previewPdf);
bind('preview-page','change',displayPreview);
bind('reader-open','click',()=>selectPdf());
bind('page-prev','click',()=>goPage(state.page-1));
bind('page-next','click',()=>goPage(state.page+1));
bind('page-number','change',()=>goPage($('page-number').value));
bind('page-number','keydown',event=>{if (event.key==='Enter') goPage($('page-number').value);});
bind('page-ocr','click',()=>requestPage(true));
bind('translate-selection','click',translateWords);
bind('selection-text','input',() => { state.index++; state.range=null; closeAnnotationTools(); closeFollowTranslation(); paintSelection(); updateReaderButtons(); });
bind('ask-selection','click',() => {
  state.quote=[markSlot()?.page || state.page,$('selection-text').value.trim()]; setChatDock(true, true); updateComposer();
});
bind('copy-selection','click',async()=>{ await navigator.clipboard.writeText($('selection-result').textContent); toast('已复制译文。'); });
function bindPdfMarks(pages, stream) {
bind(pages,'pointerdown',event=>{
  if (!event.isPrimary || event.button !== 0) return;
  const frame = event.target.closest('.paper-page');
  const slot = stream.slots[Number(frame?.dataset.page) - 1];
  if (!slot?.result) return;
  useMarkStream(stream);
  if (stream.original) focusOriginalPage(slot.page);
  else { clearSelection(); stream.setActive(slot.page); }
  event.preventDefault();
  if (startInk(event)) return;
  const hit = markAt(event, slot);
  clearSelection();
  if (reading.tool === 'eraser') return hit && deleteMark(hit.kind, hit.id);
  if (hit) annotation.click = {x:event.clientX, y:event.clientY, target:hit};
  state.anchor=nearest(event,true);
  if (state.anchor !== null || hit) { frame.setPointerCapture(event.pointerId); moveSelection(event); }
});
bind(pages,'pointermove',event=>{if (stream === markStream() && !moveInk(event)) moveSelection(event);});
bind(pages,'pointerup',event=> {
  if (stream !== markStream()) return;
  if (finishInk(event)) return;
  const click = annotation.click;
  annotation.click = null;
  if (click && Math.hypot(event.clientX-click.x, event.clientY-click.y) <= 5) return showSelectedMark(click.target);
  if (state.anchor === null) return;
  moveSelection(event); state.anchor=null;
  const slot = markSlot();
  if (!state.range || !slot?.result) return;
  const [start,end] = state.range;
  let line = null;
  let previous = '';
  $('selection-text').value = slot.result.words.slice(start,end+1).map(word=>{
    const adjacentChinese = /\p{Script=Han}$/u.test(previous) && /^\p{Script=Han}/u.test(word[4]);
    const prefix = line===null ? '' : (line===word[5] ? (adjacentChinese ? '' : ' ') : '\n');
    line=word[5]; previous=word[4]; return prefix+word[4];
  }).join('');
  $(stream.original ? 'reader-status' : 'compare-status').textContent=`第 ${slot.page} 页 · 选中 ${end-start+1} 个词`;
  updateReaderButtons();
  return receiveReaderSelection();
});
bind(pages,'pointercancel',event=>{if (stream === markStream() && !finishInk(event,true)) clearSelection();});
}
bind('new-chat','click',newChat);
bind('stop-chat','click',stopQuestion);
bind('remove-quote','click',()=>{state.quote=null; updateComposer();});
bind('chat-effort','change',async event=>{
  const effort = event.target.value;
  state.modelState.reading.qa_reasoning = effort;
  await call('reading_preference', 'qa_reasoning', effort);
});
bind('attach-page','click',()=>{state.crop=null; state.attach=!state.attach; updateComposer();});
bind('chat-input','input',updateComposer);
$('chat-input').addEventListener('keydown',event=>{
  if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){event.preventDefault();sendQuestion();}
});
$('chat-form').addEventListener('submit',sendQuestion);
for (const suggestion of all('[data-question]')) suggestion.addEventListener('click', () => { $('chat-input').value=suggestion.dataset.question; updateComposer(); $('chat-input').focus(); });

bind('open-output','click',()=>call('open_result'));
bind('save-glossary','click',async()=>{await call('save_glossary',$('glossary').value);toast('术语表已保存。');});
bind('open-prompt','click',()=>call('open_prompt'));
for (const id of ['endpoint','model','api-key']) $(id).addEventListener('input',draftChanged);
bind('reveal-key','change',()=>{$('api-key').type=$('reveal-key').checked?'text':'password';});
bind('test-model','click',testModel);
bind('save-model','click',async()=>{
  $('save-model').disabled=true;
  try{const data=await call('save_model',values(),$('api-key').value,$('remember-key').checked); renderModelState(data); setModelStatus('已保存。各工作区将使用此模型。'); toast('模型已切换。');}
  catch(error){setModelStatus(problem(error));}
  finally{$('save-model').disabled=false;}
});
bind('clear-key','click',async()=>{await call('clear_key',values());$('api-key').value='';draftChanged();setModelStatus('此地址的已保存密钥已清除。');});
bind('model-list','change',event=>{
  if (!event.target.value) return;
  $('model').value = event.target.value;
  draftChanged();
});
bind('refresh-model-list','click',refreshModelOptions);
bind('create-shortcut','click',async()=>{await call('shortcut');toast('桌面快捷方式已创建。');});

async function initialize() {
  if (state.initialized) return;
  state.initialized = true;
  try {
    const config = await call('state');
    renderModelState(config);
    applyReadingPreferences(config.reading || {});
    setSidebar(config.reading?.sidebar_open !== false);
    show('reader');
    loadRecentReading();
    updateFiles(); updateReaderButtons(); updateComposer();
    if (config.reading?.resume_reading !== false) await restoreTabs(config.reading?.workspace_tabs);
    if (config.showOnboarding) openGuide(true);
    else {
      if (config.release?.unread) Promise.resolve(showReleaseBubble()).catch(error => toast(problem(error), true));
      if (config.reading?.resume_reading !== false) restoreReading().catch(error => toast(problem(error), true));
    }
    $('auto-update').checked = config.reading?.auto_update !== false;
    if ($('auto-update').checked) setTimeout(() => checkOnlineUpdate(true), 2500);
    refreshHistory(); setInterval(pollJobs,350);
  } catch (error) { toast(problem(error),true); }
}
initPdfWorkspace();
bindPdfMarks('original-pages',originalPdf);
bindPdfMarks('compare-pages',translatedPdf);
initStudioMotion();
initActions();
initReadingUi();
initWorkspace();
window.addEventListener('pywebviewready', initialize);
if (window.pywebview?.api) initialize();
