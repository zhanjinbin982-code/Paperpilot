'use strict';

const chatProgress = {
  preparing:'正在检索相关页面…', waiting:'正在等待模型…', thinking:'模型正在思考…', answering:'正在生成回答…',
  cancelled:'已停止生成', error:'生成中断',
};

function scrollChat() { $('chat-scroll').scrollTop = $('chat-scroll').scrollHeight; }

function updateComposer() {
  $('send-chat').hidden = state.asking;
  $('stop-chat').hidden = !state.asking;
  $('send-chat').disabled = !state.paper || !$('chat-input').value.trim();
  $('attach-page').disabled = !state.paper;
  $('attach-page').setAttribute('aria-pressed', String(state.attach));
  $('attachment-label').textContent = state.attach && state.paper ? (state.crop ? '局部 · ' + state.crop.page : '第 ' + state.page) + ' 页' : '';
  $('chat-quote').hidden = !state.quote;
  $('chat-quote').firstElementChild.textContent = state.quote ?
    '引用第 ' + state.quote[0] + ' 页 · ' + state.quote[1].replace(/\s+/g, ' ').slice(0, 90) : '';
}

function newChat() {
  if (state.answerRequest) stopQuestion(false);
  state.thread = crypto.randomUUID();
  state.turns = [];
  state.quote = null;
  state.attach = false;
  state.crop = null;
  $('chat-input').value = '';
  $('chat-status').textContent = '回答中的页码可以打开原文。';
  for (const row of $('messages').querySelectorAll('.message')) row.remove();
  $('chat-welcome').hidden = false;
  updateComposer();
}

function addChatMessage(role) {
  const row = node('article', null, 'message ' + role);
  if (role === 'assistant') row.append(node('span', 'P', 'avatar'));
  const body = node('div', null, 'message-body');
  row.append(body);
  $('chat-welcome').hidden = true;
  $('messages').append(row);
  return body;
}

function addPendingAnswer(question) {
  const body = addChatMessage('assistant');
  const disclosure = node('details', null, 'answer-reasoning');
  const heading = node('summary', '模型思考');
  const reasoning = node('div', null, 'answer-reasoning-text');
  disclosure.append(heading, reasoning);
  disclosure.hidden = true;
  const content = node('div', null, 'answer-prose');
  const progress = node('p', chatProgress.preparing, 'answer-progress');
  progress.setAttribute('role', 'status');
  body.append(disclosure, content, progress);
  return {id:null, stopped:false, question, heading, reasoning, disclosure, content, progress,
    text:'', thought:'', pages:[], format:{mathCache:new Map(), imageCache:new Map()}};
}

function updatePendingAnswer(entry, data) {
  const scroller = $('chat-scroll');
  const stickToEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 70;
  if (data.reasoning) {
    entry.thought += data.reasoning;
    entry.disclosure.hidden = false;
    const nearEnd = entry.reasoning.scrollHeight - entry.reasoning.scrollTop - entry.reasoning.clientHeight < 33;
    entry.reasoning.textContent = entry.thought;
    if (nearEnd) entry.reasoning.scrollTop = entry.reasoning.scrollHeight;
  }
  const heading = data.status === 'thinking' ? '模型思考中…' : '模型思考';
  if (entry.heading.textContent !== heading) entry.heading.textContent = heading;
  if (data.pages) entry.pages = data.pages;
  if (data.text) {
    entry.text += data.text;
    const overflow = '.answer-table-scroll, .math-scroll, pre';
    const horizontalOffsets = [...entry.content.querySelectorAll(overflow)].map(element => element.scrollLeft);
    renderBody(entry.content, entry.text, entry.pages, entry.format);
    entry.content.querySelectorAll(overflow).forEach((element, index) => {
      if (horizontalOffsets[index]) element.scrollLeft = horizontalOffsets[index];
    });
  }
  const label = data.error || chatProgress[data.status] || '';
  if (entry.progress.textContent !== label) entry.progress.textContent = label;
  entry.progress.hidden = !label;
  entry.progress.classList.toggle('answer-error', data.status === 'error');
  if (stickToEnd) scrollChat();
}

function finishQuestion(entry, data) {
  if (state.answerRequest !== entry) return;
  state.answerRequest = null;
  state.asking = false;
  if (data.status === 'done') {
    state.turns.push([entry.question, entry.text]);
    const reply = {thread:state.thread, question:entry.question, answer:entry.text, page:entry.page, pages:entry.pages};
    state.paper.replies.push(reply);
    addReplyActions(entry.content, reply);
    $('chat-status').textContent = data.truncated ? '回答已达到生成上限，可以继续追问。' :
      '本轮参考页码 · ' + (entry.pages.join('、') || '—');
  } else {
    $('chat-status').textContent = data.status === 'cancelled' ? '已停止生成。' : '可检查模型设置，再发送这条问题。';
    if (!entry.text.trim() && !$('chat-input').value) $('chat-input').value = entry.question;
  }
  updateComposer();
}

function stopQuestion(keepReply = true) {
  const entry = state.answerRequest;
  if (!entry) return;
  entry.stopped = true;
  if (entry.id) call('stop_paper_answer', entry.id).catch(() => {});
  if (keepReply !== false) updatePendingAnswer(entry, {status:'cancelled'});
  finishQuestion(entry, {status:'cancelled'});
}

async function sendQuestion(event) {
  event?.preventDefault();
  const question = $('chat-input').value.trim();
  if (!state.paper || !question || state.asking) return;
  const origin = state.paper;
  try { if (await runReadingCommand(question)) return; }
  catch (error) { toast(problem(error),true); return; }
  if (origin !== state.paper) return;
  if (state.asking || !state.paper) return;
  state.asking = true;
  $('chat-input').value = '';
  const {attach, paper, crop} = state;
  const page = crop?.page || state.page;
  const user = addChatMessage('user');
  user.textContent = question;
  if (crop) { const preview = node('img', null, 'clip-preview'); preview.src = crop.preview; user.append(preview); }
  else if (attach) addChatPagePreview(user, paper, page);
  const entry = addPendingAnswer(question);
  entry.page = page;
  state.answerRequest = entry;
  scrollChat();
  updateComposer();
  try {
    entry.id = await call('start_paper_answer', paper.path, page, question, state.turns,
      state.quote, crop?.box || attach, $('chat-effort').value || 'default', paper.id, state.thread);
    if (crop && state.crop === crop) { state.crop = null; state.attach = false; updateComposer(); }
    if (entry.stopped) { await call('stop_paper_answer', entry.id); return; }
    while (state.answerRequest === entry) {
      const data = await call('poll_paper_answer', entry.id);
      if (state.answerRequest !== entry) return;
      updatePendingAnswer(entry, data);
      if (['done', 'cancelled', 'error'].includes(data.status)) { finishQuestion(entry, data); break; }
      await new Promise(resolve => setTimeout(resolve, 130));
    }
  } catch (error) {
    if (state.answerRequest !== entry) return;
    const data = {status:'error', error:problem(error)};
    updatePendingAnswer(entry, data);
    finishQuestion(entry, data);
  }
}

async function addChatPagePreview(container, paper, page) {
  const label = '附图 · 第 ' + page + ' 页';
  const preview = button(null, () => { if (state.paper === paper) goPage(page); }, 'quiet chat-page-preview');
  preview.append(node('span', label));
  container.append(preview);
  try {
    let source = originalPdf.slots[page - 1]?.image?.src;
    if (!source) {
      const data = await call('read_page', paper.path, page, 300, false, false);
      source = 'data:image/png;base64,' + data.image;
    }
    if (!preview.isConnected) return;
    const scroller = $('chat-scroll');
    const stickToEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 70;
    const image = node('img');
    image.alt = '论文第 ' + page + ' 页缩略图';
    image.src = source;
    preview.prepend(image);
    if (stickToEnd) scrollChat();
  } catch { /* The page link still works if the preview is unavailable. */ }
}
