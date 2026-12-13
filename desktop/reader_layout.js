'use strict';

const paneDefaults = {reader_sidebar_share:31, compare_sidebar_share:32, compare_source_share:50, reader_tools_share:46};
const paneHandles = [
  {id:'resize-inspector', frame:'reader-layout', end:true, property:'--sidebar-share',
    key:() => reading.comparing ? 'compare_sidebar_share' : 'reader_sidebar_share'},
  {id:'resize-compare', frame:'pdf-workspace', property:'--source-share', key:() => 'compare_source_share'},
  {id:'resize-chat', frame:'reader-inspector', verticalAxis:true, property:'--tools-share', key:() => 'reader_tools_share'},
];
const paneResizing = {active:false, saves:Promise.resolve()};

function syncReaderLayout() {
  $('resize-inspector').hidden = $('reader-inspector').hidden;
  $('resize-compare').hidden = !reading.comparing;
  $('resize-chat').hidden = $('reader-chat-dock').hidden || !reading.tools;
  for (const handle of paneHandles) {
    const key = handle.key();
    setPaneSize(handle, reading.options[key] ?? paneDefaults[key]);
  }
}

function paneGeometry(handle) {
  const frame = $(handle.frame);
  const divider = $(handle.id);
  const box = frame.getBoundingClientRect();
  if (handle.verticalAxis) {
    const tabs = frame.querySelector('.inspector-tabs').offsetHeight;
    const length = frame.clientHeight - tabs - divider.offsetHeight;
    return {start:box.top + frame.clientTop + tabs, length, min:85, remaining:170};
  }
  const length = frame.clientWidth - divider.offsetWidth;
  const sidebar = handle.id === 'resize-inspector';
  return {
    start:box.left + frame.clientLeft, length,
    min:Math.min(sidebar ? 250 : 240, length * (sidebar ? .39 : .36)),
    remaining:Math.min(sidebar ? (reading.comparing ? 420 : 295) : 240, length * (sidebar ? .59 : .36)),
  };
}

function setPaneSize(handle, requested) {
  const frame = $(handle.frame);
  const divider = $(handle.id);
  const {length, min, remaining} = paneGeometry(handle);
  const lower = length > 0 ? Math.min(50, Math.ceil(100 * min / length)) : 1;
  const upper = length > 0 ? Math.max(lower, Math.min(99, Math.floor(100 - 100 * remaining / length))) : 99;
  const value = Math.max(lower, Math.min(upper, requested));
  if (handle.verticalAxis) {
    frame.style.setProperty(handle.property, value + 'fr');
    frame.style.setProperty('--chat-share', (100 - value) + 'fr');
  } else {
    frame.style.setProperty(handle.property, value + '%');
  }
  divider.setAttribute('aria-valuemin', String(handle.verticalAxis ? 100 - upper : lower));
  divider.setAttribute('aria-valuemax', String(handle.verticalAxis ? 100 - lower : upper));
  divider.setAttribute('aria-valuenow', String(handle.verticalAxis ? 100 - value : value));
  return value;
}

function savePaneSize(handle, value) {
  const key = handle.key();
  reading.options[key] = value;
  paneResizing.saves = paneResizing.saves.then(() => call('reading_preference', key, value))
    .catch(error => toast(problem(error), true));
}

function initReaderLayout() {
  for (const handle of paneHandles) {
    const divider = $(handle.id);
    let dragging = null;
    divider.addEventListener('pointerdown', event => {
      if (event.button !== 0 || dragging) return;
      event.preventDefault();
      divider.focus({preventScroll:true});
      const geometry = paneGeometry(handle);
      if (geometry.length <= 0) return;
      dragging = {pointer:event.pointerId, geometry, value:null};
      divider.setPointerCapture(event.pointerId);
      divider.classList.add('dragging');
      paneResizing.active = true;
      document.body.classList.add(handle.verticalAxis ? 'dragging-rows' : 'dragging-columns');
    });
    divider.addEventListener('pointermove', event => {
      if (dragging?.pointer !== event.pointerId) return;
      const {start, length} = dragging.geometry;
      const at = (handle.verticalAxis ? event.clientY : event.clientX) - start;
      const share = Math.round(100 * (handle.end ? length - at : at) / length);
      dragging.value = setPaneSize(handle, share);
    });
    function complete(event) {
      if (dragging?.pointer !== event.pointerId) return;
      if (dragging.value != null) savePaneSize(handle, dragging.value);
      dragging = null;
      divider.classList.remove('dragging');
      document.body.classList.remove('dragging-rows', 'dragging-columns');
      paneResizing.active = false;
      for (const pdf of [originalPdf, translatedPdf]) {
        pdf.layout();
        if (pdf.slots.length && pdf.scroll.clientWidth) pdf.prefetch();
      }
    }
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) divider.addEventListener(event, complete);
    divider.addEventListener('dblclick', () => {
      const value = paneDefaults[handle.key()];
      setPaneSize(handle, value);
      savePaneSize(handle, value);
    });
    divider.addEventListener('keydown', event => {
      const [less, more] = handle.verticalAxis ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
      if (![less, more, 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const current = Number(divider.getAttribute('aria-valuenow'));
      const share = handle.verticalAxis ? 100 - current : current;
      let target = share + (event.key === less ? -1 : 1) * (handle.end ? -1 : 1) * (event.shiftKey ? 10 : 3);
      if (event.key === 'Home') target = 1;
      if (event.key === 'End') target = 99;
      savePaneSize(handle, setPaneSize(handle, target));
    });
  }
  const observer = new ResizeObserver(() => { if (!paneResizing.active) syncReaderLayout(); });
  observer.observe($('reader-layout'));
  observer.observe($('reader-inspector'));
  observer.observe($('pdf-workspace'));
}
