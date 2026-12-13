'use strict';

const annotation = {selected:null, click:null, selectionMenu:false, undo:[], redo:[], queue:Promise.resolve(), busy:0};
const markLabels = {highlight:'高亮', underline:'下划线', strikeout:'删除线'};

function markStream() { return annotation.stream || originalPdf; }
function markSlot() { return markStream().active; }
function markData(stream) { return stream.original ? reading : stream.marks; }

function useMarkStream(stream) {
  if (stream === markStream()) return;
  clearSelection();
  annotation.stream = stream;
  refreshMarkControls();
}

function annotationColor(name, role) {
  return state.modelState?.annotationColors?.[name]?.[role] || (role === 'fill' ? '#f1ca47' : '#6b4a90');
}

function palette(target, color, role, choose) {
  target.replaceChildren(...Object.entries(state.modelState?.annotationColors || {}).map(([name, info]) => {
    const swatch = button(null, () => Promise.resolve(choose(name)).catch(error => toast(problem(error), true)), 'color-swatch');
    swatch.style.setProperty('--swatch', info[role]);
    swatch.title = info.label;
    swatch.setAttribute('aria-label', info.label);
    swatch.setAttribute('aria-pressed', String(name === color));
    return swatch;
  }));
}

function selectionBoxes() {
  const result = markSlot()?.result;
  if (!state.range || !result) return [];
  const [start, end] = state.range;
  const lines = new Map();
  const bound = n => Math.max(0, Math.min(1, n));
  for (const [x0,y0,x1,y1,,line] of result.words.slice(start,end+1)) {
    const box = [x0,y0,x1,y1].map(bound);
    if (box[0] >= box[2] || box[1] >= box[3]) continue;
    const current = lines.get(line);
    lines.set(line, current ? [Math.min(current[0],box[0]),Math.min(current[1],box[1]),Math.max(current[2],box[2]),Math.max(current[3],box[3])] : box);
  }
  return [...lines.values()];
}

function marksOnPage(slot) {
  let index = 0;
  return markData(slot.stream).notes.filter(note => note.page === slot.page).map(note => {
    if (note.boxes.length) return {note, boxes:note.boxes};
    const x = .035 + .034 * (Math.floor(index / 20) % 18);
    const y = .055 + .043 * (index++ % 20);
    return {note, boxes:[[x, y, x + .032, y + .036]]};
  });
}

function paintPageAnnotations(slot) {
  const overlay = slot.annotations;
  if (!overlay) return;
  const marks = document.createDocumentFragment();
  for (const {note, boxes} of marksOnPage(slot)) {
    for (const [left, top, right, bottom] of boxes) {
      const style = note.boxes.length ? note.style : 'comment';
      const mark = node('span', style === 'comment' ? '✎' : null, 'annotation-mark');
      mark.dataset.style = style;
      mark.classList.toggle('mark-active', markStream() === slot.stream && annotation.selected?.id === note.id);
      mark.style.setProperty('--mark-fill', annotationColor(note.color, 'fill'));
      mark.style.setProperty('--mark-ink', annotationColor(note.color, 'ink'));
      mark.style.left = `${left * 100}%`;
      mark.style.top = `${top * 100}%`;
      mark.style.width = `${(right - left) * 100}%`;
      mark.style.height = `${(bottom - top) * 100}%`;
      marks.append(mark);
    }
  }
  overlay.replaceChildren(marks);
  paintInk(slot);
}

function paintAnnotations(stream = null) {
  for (const pdf of stream ? [stream] : [originalPdf, translatedPdf]) {
    for (const slot of pdf.mounted.keys()) paintPageAnnotations(slot);
  }
}

function paintInk(slot = markSlot()) {
  const canvas = slot?.ink;
  if (!canvas) return;
  const strokes = markData(slot.stream).ink.filter(stroke => stroke.page === slot.page);
  strokes.push(...reading.pendingStrokes.filter(stroke => stroke.page === slot.page && stroke.document === slot.stream.document));
  if (reading.stroke?.page === slot.page && reading.stroke.document === slot.stream.document) strokes.push(reading.stroke);
  if (!strokes.length) {
    if (canvas.width !== 1 || canvas.height !== 1) canvas.width = canvas.height = 1;
    return;
  }
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.round(slot.width * ratio), height = Math.round(slot.height * ratio);
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const context = canvas.getContext('2d');
  const role = document.documentElement.dataset.theme === 'night' ? 'fill' : 'ink';
  context.clearRect(0, 0, width, height);
  context.lineCap = context.lineJoin = 'round';
  for (const stroke of strokes) {
    if (stroke.points.length < 2) continue;
    context.lineWidth = Math.max(1.5 * ratio, width * .00115 * (stroke.width || 3));
    context.strokeStyle = annotationColor(stroke.color || 'purple', role);
    if (markStream() === slot.stream && annotation.selected?.id === stroke.id) {
      context.shadowColor = annotationColor(stroke.color || 'purple', 'fill');
      context.shadowBlur = 4 * ratio;
    }
    context.beginPath();
    context.moveTo(stroke.points[0][0] * width, stroke.points[0][1] * height);
    for (const [x,y] of stroke.points.slice(1)) context.lineTo(x * width, y * height);
    context.stroke();
    context.shadowBlur = 0;
  }
}

function inkPoint(event) {
  const image = markSlot().image.getBoundingClientRect();
  const normal = value => Math.round(Math.max(0, Math.min(1, value)) * 100000) / 100000;
  return [normal((event.clientX-image.left)/image.width), normal((event.clientY-image.top)/image.height)];
}

function segmentDistance(x, y, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const length = dx*dx + dy*dy;
  const t = length ? Math.max(0, Math.min(1, ((x-ax)*dx + (y-ay)*dy) / length)) : 0;
  return Math.hypot(x - ax - t*dx, y - ay - t*dy);
}

function markAt(event, slot) {
  const view = slot.image.getBoundingClientRect();
  const x = event.clientX - view.left, y = event.clientY - view.top;
  if (x < 0 || y < 0 || x > view.width || y > view.height) return null;
  for (const stroke of markData(slot.stream).ink.filter(item => item.page === slot.page).reverse()) {
    const tolerance = 5 + view.width * .000575 * stroke.width;
    for (let index = 1; index < stroke.points.length; index++) {
      const a = stroke.points[index - 1], b = stroke.points[index];
      if (segmentDistance(x, y, a[0]*view.width, a[1]*view.height, b[0]*view.width, b[1]*view.height) <= tolerance) {
        return {kind:'ink', id:stroke.id, page:stroke.page, point:[x/view.width, y/view.height]};
      }
    }
  }
  for (const {note, boxes} of marksOnPage(slot).reverse()) {
    if (boxes.some(([l,t,r,b]) => x >= l*view.width-3 && x <= r*view.width+3 && y >= t*view.height-3 && y <= b*view.height+3)) {
      return {kind:'note', id:note.id, page:note.page, point:[x/view.width, y/view.height]};
    }
  }
  return null;
}

function currentMark(target = annotation.selected) {
  if (!target) return null;
  return markData(markStream())[target.kind === 'note' ? 'notes' : 'ink'].find(item => item.id === target.id);
}

function hasPageMarks() {
  return reading.notes.some(note => note.page === state.page) || reading.ink.some(stroke => stroke.page === state.page);
}

function refreshMarkControls() {
  const hasPaper = Boolean(state.paper);
  $('pen-settings').disabled = !hasPaper;
  $('undo-ink').disabled = !hasPaper || annotation.busy > 0 || !annotation.undo.length;
  $('redo-mark').disabled = !hasPaper || annotation.busy > 0 || !annotation.redo.length;
  $('clear-page-marks').disabled = !hasPaper || annotation.busy > 0 || !hasPageMarks();
  $('export-annotations').disabled = !hasPaper || annotation.busy > 0 || !(reading.notes.length || reading.ink.length);
  $('pen-settings').style.setProperty('--swatch', annotationColor(reading.options.pen_color, 'ink'));
  const translation = translatedPdf.marks;
  const enabled = Boolean(translatedPdf.document && translatedPdf.active);
  $('compare-mark-tools').hidden = !enabled;
  $('compare-note-export').disabled = !enabled || annotation.busy > 0 || !(translation?.notes.length || translation?.ink.length);
  $('compare-comment').disabled = !enabled;
}

function resetMarkupHistory() {
  annotation.undo = [];
  annotation.redo = [];
  closeAnnotationTools();
}

function newMarkId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function queueMarkEdit(action) {
  annotation.busy++;
  refreshMarkControls();
  annotation.queue = annotation.queue.catch(() => {}).then(action).finally(() => {
    annotation.busy--;
    refreshMarkControls();
  });
  return annotation.queue;
}

function renderMarkEdit(result, document) {
  const stream = [originalPdf, translatedPdf].find(pdf => pdf.document === document);
  if (!stream) return;
  const data = markData(stream);
  data.notes = result.notes;
  data.ink = result.ink;
  if (annotation.selected && !currentMark()) closeAnnotationTools();
  drawNotes();
  renderAnnotationTools();
}

function editMarks(changes, document=markStream().document) {
  if (!document || !changes.length) return;
  const undo = annotation.undo;
  return queueMarkEdit(async () => {
    const result = await call('edit_annotations', document, changes);
    if (undo === annotation.undo && result.inverse.length) {
      undo.push({document, changes:result.inverse});
      if (undo.length > 60) undo.shift();
      annotation.redo = [];
    }
    renderMarkEdit(result, document);
  });
}

function replayMarkEdit(redo=false) {
  const history = redo ? annotation.redo : annotation.undo;
  const inverse = redo ? annotation.undo : annotation.redo;
  if (!history.length || annotation.busy) return;
  const {document, changes} = history.at(-1);
  return queueMarkEdit(async () => {
    const result = await call('edit_annotations', document, changes);
    history.pop();
    if (result.inverse.length) inverse.push({document, changes:result.inverse});
    renderMarkEdit(result, document);
    toast(redo ? '已重做标注' : '已撤销标注');
  });
}

function deleteMark(kind, id, stream=markStream()) {
  return editMarks([{kind, id, item:null}], stream.document);
}

function updateSelectedMark(fields) {
  const item = currentMark();
  if (item) return editMarks([{kind:annotation.selected.kind, id:item.id, item:{...item, ...fields}}]);
}

async function saveTextMark(style='highlight', color=reading.options.markup_color) {
  const quote = $('selection-text').value.trim();
  const boxes = selectionBoxes();
  if (!state.paper || !quote || !boxes.length) return;
  const selection = state.index;
  const item = {page:markSlot().page, quote, boxes, text:'', style, color};
  await editMarks([{kind:'note', id:newMarkId(), item}]);
  if (state.index === selection) clearSelection();
  toast(`已添加${markLabels[style]} · Ctrl+Z 撤销`);
}

function setPaperTool(tool) {
  if (tool !== reading.tool) clearSelection();
  reading.tool = tool;
  $('original-pages').dataset.tool = tool;
  $('compare-pages').dataset.tool = tool;
  for (const item of all('[data-paper-tool]')) item.setAttribute('aria-pressed', String(item.dataset.paperTool === tool));
}

function startInk(event) {
  if (reading.tool !== 'ink') return false;
  const slot = markSlot();
  if (event.button !== 0 || reading.stroke || !slot?.result) return true;
  clearSelection();
  slot.frame.setPointerCapture(event.pointerId);
  const {pen_color:color, pen_width:width} = reading.options;
  reading.stroke = {id:newMarkId(), document:slot.stream.document, page:slot.page, pointer:event.pointerId, points:[inkPoint(event)], color, width};
  return true;
}

function moveInk(event) {
  const stroke = reading.stroke;
  if (!stroke || stroke.pointer !== event.pointerId) return false;
  if (stroke.points.length >= 1500) return true;
  const point = inkPoint(event);
  const previous = stroke.points.at(-1);
  if (Math.hypot(point[0]-previous[0], point[1]-previous[1]) < .0008) return true;
  stroke.points.push(point);
  if (!reading.inkFrame) reading.inkFrame = requestAnimationFrame(() => { reading.inkFrame = 0; paintInk(); });
  return true;
}

function finishInk(event, cancel=false) {
  if (!reading.stroke || reading.stroke.pointer !== event.pointerId) return false;
  moveInk(event);
  const stroke = reading.stroke;
  reading.stroke = null;
  if (cancel || stroke.points.length < 2) { paintInk(); return true; }
  reading.pendingStrokes.push(stroke);
  editMarks([{kind:'ink', id:stroke.id, item:{page:stroke.page, points:stroke.points, color:stroke.color, width:stroke.width}}], stroke.document)
    .catch(error => toast(problem(error), true)).finally(() => {
      reading.pendingStrokes = reading.pendingStrokes.filter(item => item !== stroke);
      paintAnnotations();
    });
  return true;
}

async function jumpToNote(note, stream) {
  const box = note.boxes[0];
  if (!stream.original) setCompareOpen(true);
  useMarkStream(stream);
  const height = stream.slots[note.page - 1]?.height || 1;
  const fraction = box ? Math.max(0, box[1] - 24 / height) : 0;
  if (stream.original || pdfsLinked()) return navigatePdfs(note.page, fraction);
  stream.jump({page:note.page, fraction});
  refreshMarkControls();
}

function drawNotes() {
  const count = $('note-count');
  const streams = translatedPdf.document ? [originalPdf,translatedPdf] : [originalPdf];
  const total = streams.reduce((sum, stream) => sum + markData(stream).notes.length + markData(stream).ink.length, 0);
  count.hidden = !total;
  count.textContent = String(total);
  const remove = (kind, id, stream) => button('删除', () => deleteMark(kind, id, stream)?.catch(error => toast(problem(error), true)), 'quiet');
  $('notes-list').replaceChildren(...streams.flatMap(stream => {
    const {notes,ink} = markData(stream);
    const prefix = stream.original ? '原文' : '译文';
    return [...notes.map(note => {
    const card = node('article', null, 'note-card');
    const header = node('div', null, 'card-title');
    const actions = node('div', null, 'actions');
    const label = note.text ? '批注' : markLabels[note.style];
    const jump = button(`${prefix} ${label} · 第 ${note.page} 页`, () => jumpToNote(note, stream), 'quiet mark-label');
    jump.style.setProperty('--swatch', annotationColor(note.color, 'fill'));
    actions.append(button('编辑', () => startNote(note, false, stream), 'quiet'), remove('note', note.id, stream));
    header.append(jump, actions);
    card.append(header);
    if (note.quote) card.append(node('blockquote', note.quote));
    if (note.text) card.append(node('p', note.text));
    return card;
  }), ...ink.map(stroke => {
    const card = node('div', null, 'ink-card');
    const jump = button(`${prefix} 画笔 · 第 ${stroke.page} 页`, () => jumpToNote({page:stroke.page, boxes:[stroke.points[0]]}, stream), 'quiet mark-label');
    jump.style.setProperty('--swatch', annotationColor(stroke.color, 'ink'));
    card.append(jump, remove('ink', stroke.id, stream));
    return card;
  })];
  }));
  if (!total) $('notes-list').append(node('p', '划词后可高亮、添加批注，或用画笔在页面上标记。'));
  paintAnnotations();
  updateReadingTools();
}

function startNote(note=null, selection=false, stream=markStream()) {
  if (!stream.document || !stream.active) return;
  const quote = note?.quote || (selection ? $('selection-text').value.trim() : '');
  reading.noteDraft = {document:stream.document, page:note?.page || stream.active.page, id:note?.id || newMarkId(), quote,
    boxes:note?.boxes || (selection ? selectionBoxes() : []), style:note?.style || 'highlight', color:note?.color || reading.options.markup_color};
  $('note-title').textContent = note ? '编辑批注' : '添加批注';
  $('note-quote').textContent = quote;
  $('note-quote').hidden = !quote;
  $('note-text').value = note?.text || '';
  $('note-status').textContent = '';
  renderNotePalette();
  $('note-dialog').showModal();
  $('note-text').focus();
}

function renderNotePalette() {
  palette($('note-annotation-colors'), reading.noteDraft.color, 'fill', color => {
    reading.noteDraft.color = color;
    renderNotePalette();
  });
}

async function saveReadingNote() {
  const draft = reading.noteDraft;
  if (!draft) return;
  $('note-save').disabled = true;
  try {
    const {document, id, ...item} = draft;
    await editMarks([{kind:'note', id, item:{...item, text:$('note-text').value}}], document);
    if (reading.noteDraft !== draft) return;
    $('note-dialog').close();
    clearSelection();
    toast('批注已保存');
  } catch (error) { $('note-status').textContent = problem(error); }
  finally { $('note-save').disabled = false; }
}

function closeAnnotationTools() {
  const selected = annotation.selected;
  annotation.selected = null;
  annotation.selectionMenu = false;
  annotation.click = null;
  $('annotation-float').hidden = true;
  if (selected) paintAnnotations();
}

function placeAnnotationTools() {
  const panel = $('annotation-float');
  if ((!annotation.selected && !annotation.selectionMenu) || state.view !== 'reader') { panel.hidden = true; return; }
  const slot = markSlot();
  const image = slot?.image?.getBoundingClientRect();
  const word = state.range && slot?.result?.words[state.range[1]];
  const target = annotation.selected?.point;
  if (!image || (!target && !word)) { panel.hidden = true; return; }
  const [left, top, right, bottom] = target ? [...target, ...target] : word;
  const x = image.left + (left + right) * image.width / 2;
  const yTop = image.top + top * image.height, yBottom = image.top + bottom * image.height;
  const clip = markStream().scroll.getBoundingClientRect();
  panel.hidden = yBottom < clip.top || yTop > clip.bottom || x < clip.left || x > clip.right;
  if (panel.hidden) return;
  panel.style.left = `${Math.max(8, Math.min(innerWidth-panel.offsetWidth-8, x-panel.offsetWidth/2))}px`;
  const y = yTop - panel.offsetHeight - 8 >= clip.top ? yTop - panel.offsetHeight - 8 : yBottom + 8;
  panel.style.top = `${Math.max(8, Math.min(innerHeight-panel.offsetHeight-8, y))}px`;
}

function renderAnnotationTools() {
  const item = currentMark();
  const selection = annotation.selectionMenu && !item;
  if (!selection && !item) return;
  const isInk = annotation.selected?.kind === 'ink';
  $('annotation-float-title').textContent = selection ? '划词操作' : isInk ? '笔迹' : item.text ? '批注' : markLabels[item.style];
  $('annotation-style-actions').hidden = isInk || (!selection && !item.boxes.length);
  $('annotation-float-note').hidden = isInk;
  $('annotation-float-note').textContent = item?.text ? '编辑批注' : '批注';
  $('annotation-float-translate').hidden = !selection;
  $('annotation-float-copy').hidden = !selection;
  $('term-save').hidden = !selection || $('selection-text').value.length > 120;
  $('smart-selection').hidden = !selection;
  if (selection) updateSmartSelection();
  $('annotation-float-delete').hidden = selection;
  $('annotation-float-width').hidden = !isInk;
  if (isInk) $('annotation-float-width').value = item.width;
  for (const mark of all('[data-mark-style]')) {
    mark.setAttribute('aria-pressed', String(!selection && item?.style === mark.dataset.markStyle));
  }
  palette($('annotation-float-colors'), item?.color || reading.options.markup_color, isInk ? 'ink' : 'fill', async color => {
    if (!selection) return updateSelectedMark({color});
    await saveTextMark('highlight', color);
    await changeReadingPreference('markup_color', color);
  });
  placeAnnotationTools();
}

function showSelectedMark(target) {
  clearSelection();
  if (!currentMark(target)) return;
  annotation.selected = target;
  paintAnnotations();
  renderAnnotationTools();
}

function renderPenOptions() {
  const {pen_color, pen_width, markup_color} = reading.options;
  $('pen-width').value = pen_width;
  palette($('pen-colors'), pen_color, 'ink', async color => {
    await changeReadingPreference('pen_color', color);
    renderPenOptions();
  });
  palette($('default-markup-colors'), markup_color, 'fill', async color => {
    await changeReadingPreference('markup_color', color);
    renderPenOptions();
  });
}

function initAnnotationUi() {
  for (const item of all('[data-paper-tool]')) item.addEventListener('click', () => setPaperTool(item.dataset.paperTool));
  for (const item of all('[data-mark-style]')) item.addEventListener('click', () => {
    const style = item.dataset.markStyle;
    const work = annotation.selected ? updateSelectedMark({style}) : saveTextMark(style);
    Promise.resolve(work).catch(error => toast(problem(error), true));
  });
  bind('annotation-float-note','click',() => startNote(currentMark(), Boolean(state.range)));
  bind('annotation-float-close','click',clearSelection);
  bind('annotation-float-translate','click',translateReaderSelection);
  bind('annotation-float-copy','click',async () => {
    await navigator.clipboard.writeText($('selection-text').value.trim());
    toast('选区已复制');
  });
  bind('annotation-float-delete','click',() => annotation.selected && deleteMark(annotation.selected.kind, annotation.selected.id));
  bind('annotation-float-width','change',event => updateSelectedMark({width:Number(event.target.value)}));
  bind('page-comment','click',() => { useMarkStream(originalPdf); startNote(null, Boolean(state.range)); });
  bind('compare-comment','click',() => { useMarkStream(translatedPdf); startNote(null, Boolean(state.range)); });
  bind('compare-note-export','click',async () => {
    const document = translatedPdf.document;
    await annotation.queue.catch(() => {});
    if (document && await call('export_reading_annotations', document)) toast('已导出带标注的译文 PDF。');
  });
  bind('new-note','click',() => startNote());
  bind('annotate-selection','click',() => startNote(null, true));
  bind('note-cancel','click',() => $('note-dialog').close());
  bind('note-form','submit',event => { event.preventDefault(); return saveReadingNote(); });
  bind('undo-ink','click',() => replayMarkEdit());
  bind('redo-mark','click',() => replayMarkEdit(true));
  bind('pen-settings','click',() => { renderPenOptions(); $('pen-settings-dialog').showModal(); });
  bind('pen-width','change',event => changeReadingPreference('pen_width', Number(event.target.value)));
  bind('clear-page-marks','click',() => {
    useMarkStream(originalPdf);
    $('clear-mark-text').textContent = `清除第 ${state.page} 页的高亮、批注和笔迹？可通过撤销找回。`;
    $('clear-mark-dialog').showModal();
  });
  bind('clear-mark-confirm','click',async () => {
    $('clear-mark-dialog').close();
    const changes = [...reading.notes.filter(item => item.page === state.page).map(item => ({kind:'note', id:item.id, item:null})),
      ...reading.ink.filter(item => item.page === state.page).map(item => ({kind:'ink', id:item.id, item:null}))];
    await editMarks(changes, originalPdf.document);
    clearSelection();
    toast('本页标注已清除 · Ctrl+Z 撤销');
  });
  bind('export-annotations','click',async () => {
    const document = state.paper.id;
    await annotation.queue.catch(() => {});
    if (await call('export_reading_annotations', document)) toast('已导出带标注的 PDF 副本。');
  });
  window.addEventListener('resize', placeAnnotationTools);
}
