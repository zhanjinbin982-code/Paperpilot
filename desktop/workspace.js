'use strict';

const workspace = {tabs:[], drafts:new Map(), saving:Promise.resolve()};
function persistTabs() {
  const ids = workspace.tabs.map(item => item.id);
  workspace.saving = workspace.saving.then(() => call('save_workspace', ids)).catch(error => toast(problem(error),true));
}

async function restoreTabs(ids) {
  if (!Array.isArray(ids) || !ids.length) return;
  const {papers} = await call('reading_library');
  const index = new Map(papers.map(item => [item.id,item]));
  workspace.tabs = ids.map(id => index.get(id)).filter(Boolean);
  drawTabs();
}

function registerTab(paper) {
  const tab = {id:paper.id, title:paper.title, path:paper.path};
  const pos = workspace.tabs.findIndex(item => item.id === paper.id);
  if (pos < 0) workspace.tabs.push(tab);
  else workspace.tabs[pos] = tab;
  drawTabs();
  persistTabs();
}

function drawTabs() {
  const bar = $('paper-tabs');
  bar.hidden = workspace.tabs.length < 2;
  bar.replaceChildren(...workspace.tabs.map((item,index) => {
    const active = item.id === state.paper?.id;
    const group = node('div',null,'paper-tab');
    const sameTitle = workspace.tabs.some(other => other !== item && other.title === item.title);
    const label = button(sameTitle ? item.path.split(/[\\/]/).pop() : item.title,safeCatalogOpen(async () => {
      if (!active) await openPaper(item.path,'',item.id);
    }),'quiet');
    label.title = item.title;
    label.setAttribute('aria-current',String(active));
    const close = button('×',safeCatalogOpen(async () => {
      if (active) {
        const next = workspace.tabs[index+1] || workspace.tabs[index-1];
        if (!next || !await openPaper(next.path,'',next.id)) return;
      }
      workspace.tabs = workspace.tabs.filter(tab => tab.id !== item.id);
      drawTabs();
      persistTabs();
    }),'quiet');
    close.setAttribute('aria-label','关闭 '+item.title);
    group.append(label,close);
    return group;
  }));
  bar.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
}

function rememberDraft() {
  workspace.drafts.set(state.paper.id,{text:$('chat-input').value,thread:state.thread,quote:state.quote});
}

function restoreChat(paper, chosen) {
  const draft = chosen ? null : workspace.drafts.get(paper.id);
  newChat();
  const saved = draft && (draft.text || paper.replies.some(row => row.thread === draft.thread));
  state.thread = chosen || (saved && draft.thread) || paper.replies.at(-1)?.thread || state.thread;
  for (const reply of paper.replies.filter(item => item.thread === state.thread)) {
    addChatMessage('user').textContent = reply.question;
    const body = addChatMessage('assistant');
    renderBody(body, reply.answer, reply.pages);
    addReplyActions(body,reply);
    state.turns.push([reply.question,reply.answer]);
  }
  $('chat-input').value = draft?.text || '';
  state.quote = draft?.quote || null;
  updateComposer();
  requestAnimationFrame(scrollChat);
}

function addReplyActions(body,reply) {
  const actions = node('div',null,'actions reply-actions');
  const save = button('存为笔记',safeCatalogOpen(async () => {
    const notes = reply.answer.match(/[\s\S]{1,3800}/gu) || [];
    const changes = notes.map(text => ({kind:'note',id:newMarkId(),item:{
      text,quote:reply.question.slice(0,4500),page:reply.page,boxes:[],style:'highlight',color:'blue'
    }}));
    await editMarks(changes,state.paper.id);
    save.disabled = true;
    save.textContent = '已保存';
    toast('已保存到阅读笔记，可用撤销恢复。');
  }),'quiet');
  actions.append(save,button('复制',safeCatalogOpen(async () => {
    await navigator.clipboard.writeText(reply.answer);
    toast('已复制回答。');
  }),'quiet'));
  body.append(actions);
}

function workspaceDialog(title) {
  $('workspace-title').textContent = title;
  const body = $('workspace-body');
  body.replaceChildren();
  if (!$('workspace-dialog').open) $('workspace-dialog').showModal();
  revealStudioContent(body);
  return body;
}

function chatHistory() {
  const body = workspaceDialog('这篇论文的对话');
  const threads = new Map();
  for (const reply of state.paper.replies) {
    if (!threads.has(reply.thread)) threads.set(reply.thread,reply.question);
  }
  if (!threads.size) body.append(node('p','完成问答后，对话会自动保存在本机。'));
  for (const [thread,title] of [...threads].reverse()) {
    body.append(button(title,() => {
      $('workspace-dialog').close();
      restoreChat(state.paper,thread);
    },'quiet history-link'));
  }
}

function noteOptions() {
  const body = workspaceDialog('整理与导出');
  const notes = reading.notes.map(n => '第'+n.page+'页 '+n.quote+' '+n.text).join('\n');
  const compose = button('根据标注整理研究笔记',() => {
    $('workspace-dialog').close();
    setChatDock(true,true);
    $('chat-input').value = '按研究问题、方法、证据、局限和待验证问题整理下列标注。列出人物、方法与评价指标之间有证据的关联，保留页码。\n'+notes.slice(0,4200);
    updateComposer();
  });
  compose.disabled = !notes;
  body.append(compose,node('p',notes.length > 4200 ? '本次整理取前 4200 字，可在发送前编辑。' : '整理时可先预览问题，点击发送后调用当前模型。','muted'));
  for (const [kind, label] of [['md','导出 Markdown · Obsidian'],['word','导出 Word']]) {
    body.append(button(label,safeCatalogOpen(async () => {
      if (await call('export_notes',state.paper.id,kind)) toast('笔记已导出。');
    })));
  }
  body.append(node('p','导出原文摘要、文字标注和问答。画笔可通过阅读器的标注工具导出到 PDF。','muted'));
}

function libraryTools() {
  const body = workspaceDialog('备份与恢复');
  body.append(node('p','备份包含可读取的原始 PDF、文献分类、阅读设置、笔记和对话。请妥善保管 ZIP。模型密钥和译文文件需单独保管。'));
  const status = node('p','','muted');
  for (const [name,method] of [['备份文献库','backup_library'],['从备份恢复','restore_library']]) {
    body.append(button(name,async () => {
      if (state.busy || state.asking || reading.summarizing.size) { status.textContent='请等待当前任务结束。'; return; }
      const controls = [...body.querySelectorAll('button')];
      controls.forEach(control => control.disabled = true);
      status.textContent = '处理中…';
      try {
        await Promise.all([workspace.saving,reading.positionQueue,annotation.queue]);
        const result = await call(method);
        if (!result) status.textContent = '';
        else if (method === 'restore_library') location.reload();
        else status.textContent = '已备份 '+result.count+' 份 PDF。'+(result.missing.length ? '以下文件已移动或变更，仅保存记录：'+result.missing.join('、') : '');
      } catch (error) { status.textContent = problem(error); }
      finally { controls.forEach(control => control.disabled = false); }
    }));
  }
  body.append(status);
}

async function compareLibrary() {
  const body = workspaceDialog('对比文献');
  const options = node('div',null,'compare-choices');
  const report = node('div',null,'message-body');
  const submit = button('生成对比表',async () => {
    const ids = [...options.querySelectorAll('input:checked')].map(input=>input.value);
    if (ids.length < 2 || ids.length > 5) { report.textContent = '请选择 2 至 5 篇论文。'; return; }
    submit.disabled = true;
    report.textContent = '正在比对方法、证据和局限…';
    try {
      const result = await call('compare_papers',ids);
      report.replaceChildren();
      renderBody(report,result);
      report.append(button('复制 Markdown',safeCatalogOpen(() => navigator.clipboard.writeText(result)),'quiet'));
    } catch (error) { report.textContent = problem(error); }
    finally { submit.disabled = false; }
  },'primary');
  body.append(node('p','选择 2 至 5 篇论文，将相关原文片段发送给当前模型。','muted'),options,submit,report);
  for (const paper of catalog.papers) {
    const label = node('label');
    const input = node('input');
    input.type = 'checkbox';
    input.value = paper.id;
    input.checked = paper.id === catalog.selection;
    label.append(input,node('span',paper.title));
    options.append(label);
  }
}

function updateSmartSelection() {
  const text = $('selection-text').value.trim();
  let action = ['精读','逐句解释这段文字，说明上下文与作者论证的关系。'];
  if (/10\.\d{4,9}\//i.test(text)) action = ['查 DOI','doi'];
  else if (/[=∑∫√∂]/.test(text)) action = ['推导','将选中公式写成 LaTeX，逐项解释符号、假设和推导，标明缺失条件。'];
  else if ((text.match(/\d+(?:\.\d+)?%?/g)||[]).length >= 3) action = ['数据分析','提取选区的指标、单位与实验条件，整理为 Markdown 表格，解释可比较性。'];
  else if (text.length < 65) action = ['术语解释','解释所选术语在本文中的定义、英文全称及常见译法。'];
  $('smart-selection').textContent = action[0];
  $('smart-selection').onclick = safeCatalogOpen(async () => {
    if (action[1] === 'doi') await call('open_doi',text);
    else {
      state.quote = [markSlot().page,text];
      setChatDock(true,true);
      $('chat-input').value = action[1];
      updateComposer();
    }
    closeAnnotationTools();
  });
}

async function runReadingCommand(question) {
  const jump = question.match(/^(?:请|帮我)?(?:跳到|转到|打开)\s*第?\s*(\d+)\s*页$/);
  if (jump) goPage(Number(jump[1]));
  else if (/^(?:请|帮我)?(?:打开|开启|进入)沉浸(?:阅读|模式)$/.test(question)) await setImmersive(true);
  else if (/^(?:请|帮我)?(?:把|将)?(?:刚才|上一次|上一条|上条|刚刚)的?回答(?:保存|存为|保存为|整理成)笔记$/.test(question)) {
    const save = [...document.querySelectorAll('.reply-actions button:first-child')].at(-1);
    if (save) save.click(); else toast('请先完成一次问答。');
  } else if (/^(?:请|帮我)?(?:跳到|找到|定位到)(?:作者做的?)?(?:消融实验|实验结果|参考文献|结论)(?:的地方)?$/.test(question)) {
    const labels = {消融实验:'ablation',实验结果:'experimental results',参考文献:'references',结论:'conclusion'};
    const label = Object.keys(labels).find(key => question.includes(key));
    const paper = state.paper;
    const hits = await call('search_document',paper.id,labels[label]);
    if (paper !== state.paper) return true;
    if (!hits.length) hits.push(...await call('search_document',paper.id,label));
    if (paper !== state.paper) return true;
    if (!hits.length) return false;
    goPage(hits[0].page);
    setReaderTools(true);
    setReaderPane('find');
    $('paper-query').value = hits[0].match;
    await searchReadingPaper();
  } else return false;
  if ($('chat-input').value.trim() === question) $('chat-input').value = '';
  updateComposer();
  return true;
}

function cropQuestion() {
  if (document.querySelector('.crop-layer')) return;
  const slot = originalPdf.active;
  if (!slot?.image?.naturalWidth) return toast('请等待本页加载完成。');
  const image = slot.image;
  const area = node('div',null,'crop-layer');
  const frame = node('div',null,'crop-frame');
  const paper = state.paper;
  area.append(frame);
  slot.frame.append(area);
  const cancel = () => { area.remove(); document.removeEventListener('keydown',key); };
  const key = event => { if (event.key === 'Escape') cancel(); };
  document.addEventListener('keydown',key);
  toast('拖动框选要提问的区域，按 Esc 退出。');
  const point = event => {
    const rect = image.getBoundingClientRect();
    const clamp = n => Math.max(0,Math.min(n,1));
    return [clamp((event.clientX-rect.left)/rect.width),clamp((event.clientY-rect.top)/rect.height)];
  };
  let start;
  area.onpointerdown = event => {
    event.stopPropagation();
    start = point(event);
    area.setPointerCapture(event.pointerId);
  };
  area.onpointermove = event => {
    event.stopPropagation();
    if (!start) return;
    const [x,y] = point(event);
    const [a,b] = start;
    Object.assign(frame.style,{left:Math.min(x,a)*100+'%',top:Math.min(y,b)*100+'%',
      width:Math.abs(x-a)*100+'%',height:Math.abs(y-b)*100+'%'});
  };
  area.onpointercancel = cancel;
  area.onpointerup = event => {
    event.stopPropagation();
    if (!start) return;
    cancel();
    const [x,y] = point(event);
    const [a,b] = start;
    if (paper !== state.paper || Math.min(Math.abs(x-a),Math.abs(y-b)) < .01) return;
    const box = [Math.min(a,x),Math.min(b,y),Math.max(a,x),Math.max(b,y)];
    const canvas = node('canvas');
    const w = image.naturalWidth, h = image.naturalHeight;
    canvas.width = Math.min(420,Math.ceil(w*Math.abs(a-x)));
    canvas.height = Math.max(1,Math.round(canvas.width*h*Math.abs(b-y)/(w*Math.abs(a-x))));
    canvas.getContext('2d').drawImage(image,box[0]*w,box[1]*h,w*Math.abs(x-a),h*Math.abs(y-b),0,0,canvas.width,canvas.height);
    state.crop = {box,page:slot.page,preview:canvas.toDataURL()};
    state.attach = true;
    updateComposer();
    if (!$('chat-input').value) $('chat-input').value = '请解读框选区域，解释关键细节和依据。';
    updateComposer();
    $('chat-input').focus();
  };
}

async function retryJob(job) {
  if (state.busy) return toast('请等待当前任务结束。');
  show('translate');
  setBusy(true);
  try { await call('start_translation',[job.path],{pages:job.pages,ignore_cache:false}); }
  catch (error) { setBusy(false); throw error; }
}

let pendingVersion = '';

function showUpdateStatus() {
  if (!pendingVersion) return;
  $('online-status').textContent = '已校验 ' + pendingVersion +
    ($('auto-update').checked ? '，退出时自动安装。' : '，点击下方按钮安装。');
  $('update-label').textContent = '升级 ' + pendingVersion;
  $('online-check').hidden = true;
  $('online-restart').hidden = false;
}

async function checkOnlineUpdate(background = false) {
  const check = $('online-check');
  if (check.disabled || pendingVersion || (background && !$('auto-update').checked)) return;
  check.disabled = true;
  $('online-status').textContent = '正在检查更新，发现新版后会下载并校验补丁…';
  try {
    const result = await call('prepare_update');
    if (/^\d+\.\d+\.\d+$/.test(result)) {
      pendingVersion = result;
      showUpdateStatus();
    } else {
      $('online-status').textContent = result;
    }
  } catch (error) {
    $('online-status').textContent = problem(error);
  } finally {
    check.disabled = false;
  }
}

function initWorkspace() {
  bind('online-check', 'click', () => checkOnlineUpdate());
  bind('release-page', 'click', () => call('open_release_page'));
  bind('auto-update', 'change', async event => {
    const box = event.target;
    box.disabled = true;
    try {
      await call('reading_preference', 'auto_update', box.checked);
      showUpdateStatus();
    } catch (error) {
      box.checked = !box.checked;
      throw error;
    } finally {
      box.disabled = false;
    }
    if (box.checked) await checkOnlineUpdate();
  });
  bind('online-restart', 'click', async () => {
    if (state.busy || state.asking || reading.summarizing.size) {
      $('online-status').textContent = '请先等待翻译、问答或摘要完成。';
      return;
    }
    await Promise.all([workspace.saving, reading.positionQueue, annotation.queue]);
    await call('restart_for_update');
  });
  for (const item of all('.nav-group button')) {
    item.title = item.textContent.trim();
    item.setAttribute('aria-label',item.title);
  }
  bind('term-save','click',() => {
    const source = $('selection-text').value.trim().replace(/\s+/g,' ');
    closeAnnotationTools();
    const form = workspaceDialog('加入术语表');
    const target = node('input');
    target.placeholder = '固定译法';
    target.maxLength = 200;
    form.append(node('strong',source),target,button('保存译法',safeCatalogOpen(async () => {
      if (!target.value.trim()) return target.focus();
      const base = $('glossary').value || await call('glossary');
      const quote = value => '"' + value.replaceAll('"','""') + '"';
      const next = base.trimEnd()+'\n'+quote(source)+','+quote(target.value.trim())+',zh-CN\n';
      await call('save_glossary',next);
      $('glossary').value = next;
      $('workspace-dialog').close();
      toast('术语已保存。');
    }),'primary'));
    target.focus();
  });
  bind('usage-open','click',async () => {
    const body = workspaceDialog('本机问答用量');
    body.append(node('p','仅统计服务返回用量的论文问答。翻译、摘要、赠送额度和实际费用以服务商账单为准。','muted'));
    const items = await call('usage_report');
    if (!items.length) body.append(node('p','还没有收到模型用量记录。'));
    for (const row of items) body.append(node('p',row.model+' · '+row.calls+' 次 · 输入 '+row.sent+' / 输出 '+row.received+' tokens'));
  });
  bind('update-check','click',async () => {
    const result = await call('check_local_update');
    if (result) $('release-version').textContent = result;
  });
  bind('chat-export', 'click', async () => {
    if (!state.paper || !state.turns.length) return toast('完成一轮问答后即可导出。');
    if (state.asking) return toast('请等当前回答完成后再导出。');
    const control = $('chat-export');
    control.disabled = true;
    try {
      if (await call('export_chat', state.paper.id, state.thread)) {
        toast('当前对话已保存为 Markdown。');
      }
    } finally {
      control.disabled = false;
    }
  });
  bind('chat-history','click',chatHistory);
  bind('library-tools','click',libraryTools);
  bind('library-compare','click',compareLibrary);
  bind('crop-page','click',cropQuestion);
  bind('note-options','click',noteOptions);
  bind('bubble-interval','change',async event => {
    await changeReadingPreference('bubble_interval',Number(event.target.value));
    companion.next = reading.elapsed + reading.options.bubble_interval*60000;
  });
}
