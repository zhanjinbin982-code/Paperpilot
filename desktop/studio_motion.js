'use strict';

const studioReduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const studioMotionCurve = 'cubic-bezier(.22, 1, .36, 1)';
const studioDialogs = new WeakMap();
const studioReveals = new WeakMap();

function revealStudioContent(element, delay = 0) {
  if (!element || studioReduceMotion.matches) return;
  studioReveals.get(element)?.cancel();
  studioReveals.set(element, element.animate(
    [{opacity:0, transform:'translateY(9px)'}, {opacity:1, transform:'none'}],
    {duration:280, delay, easing:studioMotionCurve, fill:'backwards'}
  ));
}

function openStudioDialog(dialog, origin) {
  if (dialog.open) return;
  const source = origin?.getBoundingClientRect?.() || origin;
  dialog.showModal();
  if (studioReduceMotion.matches) return;
  const rect = dialog.getBoundingClientRect();
  const offset = (start, length, center, limit) => Math.max(-limit, Math.min(limit, (start + length / 2 - center) * .13));
  const x = source?.width ? offset(source.left, source.width, rect.left + rect.width / 2, 39) : 0;
  const y = source?.height ? offset(source.top, source.height, rect.top + rect.height / 2, 28) : -6;
  const departure = `translate(${x}px, ${y}px) scale(.94)`;
  const shell = dialog.animate(
    [{opacity:.4, transform:departure}, {opacity:1, transform:'none'}],
    {duration:290, easing:studioMotionCurve}
  );
  const content = Array.from(dialog.children, element => element.animate(
    [{opacity:0, transform:'translateY(3px)'}, {opacity:1, transform:'none'}],
    {duration:116, delay:75, easing:studioMotionCurve, fill:'backwards'}
  ));
  studioDialogs.set(dialog, {departure, shell, content, closing:false});
}

function closeStudioDialog(dialog, value) {
  const state = studioDialogs.get(dialog);
  if (!state || studioReduceMotion.matches) { dialog.close(value); return; }
  if (state.closing) return;
  state.closing = true;
  const live = getComputedStyle(dialog);
  const position = {opacity:live.opacity, transform:live.transform};
  state.shell.cancel();
  for (const motion of state.content) {
    const element = motion.effect.target;
    const opacity = getComputedStyle(element).opacity;
    motion.cancel();
    element.animate([{opacity}, {opacity:0}], {duration:60, fill:'forwards'});
  }
  state.shell = dialog.animate([position, {opacity:0, transform:state.departure}],
    {duration:190, easing:'cubic-bezier(.4,0,1,1)'});
  state.shell.finished.then(() => {
    if (dialog.open) dialog.close(value);
  }).catch(() => {});
}

function initStudioMotion() {
  for (const dialog of document.querySelectorAll('#appearance-dialog,#release-dialog')) {
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      closeStudioDialog(dialog, dialog.returnValue);
    });
    dialog.addEventListener('submit', event => {
      if (event.target.method !== 'dialog') return;
      event.preventDefault();
      closeStudioDialog(dialog, event.submitter?.value || '');
    });
    dialog.addEventListener('close', () => {
      studioDialogs.get(dialog)?.shell.cancel();
      for (const child of dialog.children) for (const animation of child.getAnimations()) animation.cancel();
      studioDialogs.delete(dialog);
    });
  }
  for (const surface of document.querySelectorAll('.sidebar,.toolbar')) {
    let point;
    let frame = 0;
    surface.addEventListener('pointermove', event => {
      if (studioReduceMotion.matches || event.pointerType !== 'mouse') return;
      point = {x:event.clientX, y:event.clientY};
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const box = surface.getBoundingClientRect();
        surface.style.setProperty('--surface-x', `${point.x - box.left}px`);
        surface.style.setProperty('--surface-y', `${point.y - box.top}px`);
      });
    }, {passive:true});
    surface.addEventListener('pointerleave', () => {
      cancelAnimationFrame(frame);
      frame = 0;
      surface.style.removeProperty('--surface-x');
      surface.style.removeProperty('--surface-y');
    });
  }
}

function animateWorkspace(view) {
  if (studioReduceMotion.matches) return;
  revealStudioContent(view);
  const sections = view.querySelectorAll(':scope > .card, :scope > .overview > *, :scope > .reader-layout, :scope > .settings-grid > *');
  Array.from(sections).slice(0, 5).forEach((section, index) => revealStudioContent(section, 35 + index * 32));
}

function initFluidMotion() {
  const surfaces = '.nav-group button,.button,.model-pill,.companion-toggle,.inspector-tabs button';
  document.addEventListener('pointerdown', event => {
    if (studioReduceMotion.matches || event.button !== 0) return;
    const target = event.target.closest(surfaces);
    if (!target || target.disabled) return;
    const rect = target.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    target.animate([
      {scale:'1'}, {scale:'.955', offset:.24}, {scale:'1.012', offset:.7}, {scale:'1'}
    ], {duration:320, easing:'ease-out'});
    const light = node('span', null, 'tap-light');
    light.style.left = x + 'px';
    light.style.top = y + 'px';
    target.append(light);
    const glow = light.animate([{opacity:.9, scale:'.18'}, {opacity:0, scale:'1'}],
      {duration:400, easing:studioMotionCurve});
    glow.finished.then(() => light.remove(), () => light.remove());
  }, {passive:true});
}

async function loadRecentReading() {
  try {
    const {papers} = await call('reading_library');
    $('recent-links').replaceChildren(...papers.slice(0, 3).map(paper => {
      const row = button(null, safeCatalogOpen(() => openCatalogPaper(paper)), 'quiet');
      row.append(node('span', paper.title), node('small', '第 ' + paper.page + ' 页'));
      row.title = paper.title;
      return row;
    }));
    $('recent-reading').hidden = !papers.length;
  } catch (error) { toast(problem(error), true); }
}

function suggestForPage(result) {
  const action = $('context-question');
  action.hidden = !result;
  if (!result) return;
  const text = result.words.map(word => word[4]).join(' ');
  const match = text.match(/(?:\bFig(?:ure)?\.?|\bTable|图|表)\s*(?:[0-9]+[a-z]?|[IVX]+)(?![a-z0-9])/i);
  let topic = '用三句话解释本页的核心观点';
  if (match) topic = '解读 ' + match[0] + ' 的证据与结论';
  else if (/limitation|future work|局限|展望/i.test(text)) topic = '分析方法的局限与改进方向';
  else if (/experiment|benchmark|ablation|baseline|实验/i.test(text)) topic = '梳理实验对照和关键指标';
  else if (/abstract|摘要/i.test(text)) topic = '提炼研究动机与创新点';
  else if (/algorithm|theorem|equation|公式/i.test(text)) topic = '逐步解释推导中的假设和符号';
  action.textContent = result.words.length ? '第 ' + state.page + ' 页 · ' + topic + ' ↗' : '识别本页文字';
  action.onclick = () => {
    if (!result.words.length) return $('page-ocr').click();
    $('chat-input').value = '请结合第 ' + state.page + ' 页，' + topic + '。引用对应页码，区分论文原文与推断。';
    updateComposer();
    $('chat-input').focus();
  };
}

function initActions() {
  initFluidMotion();
  const ribbon = $('paper-ribbon');
  if (!studioReduceMotion.matches) {
    ribbon.animate([{opacity:0, transform:'translate(24px,-48%) rotate(-3deg)'}, {opacity:1, transform:'translate(0,-50%)'}],
      {duration:780, easing:studioMotionCurve});
  }
  bind('mark-toggle', 'click', () => {
    const tools = $('mark-bar');
    tools.hidden = !tools.hidden;
    $('mark-toggle').setAttribute('aria-pressed', String(!tools.hidden));
    if (tools.hidden) setPaperTool('select');
    else revealStudioContent(tools);
  });
  bind('landing-library', 'click', () => show('library'));
  const dialog = $('quick-dialog');
  const query = $('quick-query');
  const list = $('quick-results');
  let papers = [];
  let cursor = 0;
  function highlight(index) {
    if (!list.children.length) return;
    cursor = (index + list.children.length) % list.children.length;
    for (const row of list.children) row.classList.toggle('current', row === list.children[cursor]);
    list.children[cursor].scrollIntoView({block:'nearest'});
  }
  function refresh() {
    const search = query.value.trim().toLowerCase();
    const entries = [['打开 PDF', () => selectPdf()]];
    if (state.paper) {
      const number = Number(search.match(/^(?:第\s*)?(\d+)\s*页?$/)?.[1]);
      if (number > 0 && number <= state.paper.pages) entries.unshift(['跳到第 ' + number + ' 页', () => { show('reader'); goPage(number); }]);
      for (const [label, id] of [['全文翻译与对照','reader-compare'],['沉浸阅读','reader-focus'],['跟随翻译','follow-toggle']]) {
        entries.push([label, () => { show('reader'); $(id).click(); }]);
      }
      entries.push(['论文问答', () => { show('reader'); setChatDock(true, true); }]);
      for (const [label, pane] of [['论文与摘要','info'],['阅读笔记','notes'],['查找正文','find']]) {
        entries.push([label, () => { show('reader'); setReaderTools(true); setReaderPane(pane, true); }]);
      }
    }
    entries.push(...Object.entries(names).map(([key, label]) => [label, () => show(key)]));
    const matches = entries.filter(([label]) => label.startsWith('跳到第') || label.toLowerCase().includes(search));
    for (const paper of papers) {
      if (matches.length >= 24) break;
      if ([paper.title,paper.author,paper.tags,paper.doi].join(' ').toLowerCase().includes(search)) {
        matches.push([paper.title, () => openCatalogPaper(paper), '第 ' + paper.page + ' 页']);
      }
    }
    list.replaceChildren(...matches.map(([label, run, hint]) => {
      const row = button(null, safeCatalogOpen(() => { dialog.close(); return run(); }), 'quiet');
      row.append(node('span', label), node('small', hint || '↵'));
      return row;
    }));
    highlight(0);
  }
  async function open() {
    if (document.querySelector('dialog[open]')) return;
    query.value = '';
    dialog.showModal();
    revealStudioContent(dialog);
    query.focus();
    refresh();
    papers = (await call('reading_library')).papers;
    if (dialog.open) refresh();
  }
  bind('quick-open','click',open);
  query.addEventListener('input', refresh);
  query.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Enter') list.children[cursor]?.click();
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      highlight(cursor + (event.key === 'ArrowDown' ? 1 : -1));
    }
  });
  dialog.addEventListener('click', event => {
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });
  document.addEventListener('keydown', event => {
    if (event.ctrlKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      $('quick-open').click();
    }
  });
}
