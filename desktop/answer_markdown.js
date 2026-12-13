'use strict';

const answerMarkdown = window.markdownit({html:false, breaks:true, maxNesting:20});
const mathDelimiters = [['$$', '$$'], ['\\[', '\\]'], ['\\(', '\\)'], ['$', '$']];

function closingMath(source, start, end, delimiter) {
  for (let pos = start; pos < end; pos++) {
    if (source.startsWith(delimiter, pos) && pos + delimiter.length <= end) {
      if (delimiter !== '$' || (source[pos - 1] !== '$' && source[pos + 1] !== '$' &&
          !/\s/.test(source[pos - 1]) && !/\d/.test(source[pos + 1] || ''))) return pos;
    }
    if (source[pos] === '\\') pos++;
  }
  return -1;
}

answerMarkdown.inline.ruler.before('escape', 'paper_math', (state, silent) => {
  const {src, pos, posMax} = state;
  const pair = mathDelimiters.find(([open]) => src.startsWith(open, pos));
  if (!pair) return false;
  const [open, close] = pair;
  const start = pos + open.length;
  if (open === '$' && (src[pos - 1] === '$' || !src[start] || /\s/.test(src[start]))) return false;
  const newline = src.indexOf('\n', start);
  const limit = open === '$' && newline >= 0 ? Math.min(posMax, newline) : posMax;
  const end = closingMath(src, start, limit, close);
  if (end <= start || !src.slice(start, end).trim()) return false;
  if (!silent) state.push(open === '$$' || open === '\\[' ? 'math_display' : 'math_inline', '', 0).content = src.slice(start, end);
  state.pos = end + close.length;
  return true;
});

answerMarkdown.block.ruler.before('fence', 'paper_math', (state, first, last, silent) => {
  if (state.sCount[first] - state.blkIndent >= 4) return false;
  const line = index => state.src.slice(state.bMarks[index] + state.tShift[index], state.eMarks[index]);
  const opening = line(first);
  const pair = mathDelimiters.slice(0, 2).find(([open]) => opening.startsWith(open));
  if (!pair) return false;
  const [open, close] = pair;
  const lines = [];
  for (let index = first; index < last; index++) {
    if (index > first && state.sCount[index] < state.blkIndent && line(index).trim()) return false;
    const text = index === first ? opening.slice(open.length) : line(index);
    const end = closingMath(text, 0, text.length, close);
    if (end >= 0) {
      if (text.slice(end + close.length).trim()) return false;
      lines.push(text.slice(0, end));
      const formula = lines.join('\n').trim();
      if (!formula) return false;
      if (!silent) {
        const token = state.push('math_display', '', 0);
        token.block = true;
        token.content = formula;
        state.line = index + 1;
      }
      return true;
    }
    lines.push(text);
  }
  return false;
}, {alt:['paragraph', 'blockquote', 'list']});

answerMarkdown.inline.ruler.before('link', 'paper_citation', (state, silent) => {
  if (state.src[state.pos] !== '[') return false;
  const match = /^\[第\s*(\d+)\s*页\]/.exec(state.src.slice(state.pos, state.posMax));
  if (!match || !state.env.pages?.has(Number(match[1]))) return false;
  if (!silent) state.push('paper_citation', '', 0).content = String(Number(match[1]));
  state.pos += match[0].length;
  return true;
});

function mathHtml(token, displayMode, env) {
  const key = displayMode + ':' + token.block + ':' + token.content;
  if (env.mathCache?.has(key)) return env.mathCache.get(key);
  let html;
  try {
    if (token.content.length > 6000) throw new Error('Long formula');
    html = window.katex.renderToString(token.content, {displayMode, trust:false, throwOnError:true,
      strict:'ignore', maxExpand:600, maxSize:30});
  } catch {
    html = '<code class="formula-source">' + answerMarkdown.utils.escapeHtml(token.content) + '</code>';
  }
  if (displayMode) {
    const tag = token.block ? 'div' : 'span';
    html = '<' + tag + ' class="math-scroll" tabindex="0" aria-label="独立公式">' + html + '</' + tag + '>';
  }
  if (env.mathCache && env.mathCache.size < 200) env.mathCache.set(key, html);
  return html;
}

Object.assign(answerMarkdown.renderer.rules, {
  math_inline:(tokens, index, _options, env) => mathHtml(tokens[index], false, env),
  math_display:(tokens, index, _options, env) => mathHtml(tokens[index], true, env),
  paper_citation:(tokens, index) => {
    const page = Number(tokens[index].content);
    return '<button type="button" class="citation" data-citation-page="' + page + '">第 ' + page + ' 页</button>';
  },
  table_open:() => '<div class="answer-table-scroll" tabindex="0" aria-label="回答表格"><table>',
  table_close:() => '</table></div>',
  link_open:() => '<span class="answer-link-text">',
  link_close:() => '</span>',
  image:(tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const alt = renderer.renderInlineAsText(token.children || [], options, env).trim() || '回答图片';
    const source = chatImageSource(token.attrGet('src'));
    if (!source) return answerMarkdown.utils.escapeHtml(alt);
    const id = env.images.push({...source, alt}) - 1;
    return '<span class="answer-image" data-answer-image="' + id + '"></span>';
  },
});

function chatImageSource(source) {
  if (!source || source.length > 6_000_000) return null;
  if (/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(source)) return {source, embedded:true};
  try {
    const url = new URL(source);
    const host = url.hostname;
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        /^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/i.test(host) && !/\.(?:local|localhost|internal|test|invalid|onion|example)$/i.test(host)) {
      return {source:url.href, embedded:false};
    }
  } catch { /* Relative or malformed targets have no network access. */ }
  return null;
}

function renderAnswerImage(attachment) {
  const figure = node('span', null, 'answer-image-media');
  const info = node('span', null, 'answer-image-status');
  info.setAttribute('role', 'status');
  function load() {
    const image = node('img');
    image.alt = attachment.alt;
    image.referrerPolicy = 'no-referrer';
    image.decoding = 'async';
    image.addEventListener('error', () => {
      info.textContent = attachment.alt + ' · 图片暂时无法加载';
      image.hidden = true;
      if (!attachment.embedded) figure.append(button('重试', load, 'quiet'));
    }, {once:true});
    image.src = attachment.source;
    info.textContent = '';
    figure.replaceChildren(image, info);
  }
  if (attachment.embedded) load();
  else figure.append(node('span', attachment.alt), button('加载图片', load, 'quiet'));
  return figure;
}

function renderBody(target, text, pages = [], format = {}) {
  const template = document.createElement('template');
  const images = [];
  template.innerHTML = answerMarkdown.render(text, {pages:new Set(pages), mathCache:format.mathCache, images});
  for (const element of template.content.querySelectorAll('[style]')) {
    const css = element.getAttribute('style');
    element.removeAttribute('style');
    element.style.cssText = css;
  }
  for (const citation of template.content.querySelectorAll('[data-citation-page]')) {
    citation.addEventListener('click', () => { show('reader'); goPage(Number(citation.dataset.citationPage)); });
  }
  for (const holder of template.content.querySelectorAll('[data-answer-image]')) {
    const index = Number(holder.dataset.answerImage);
    const attachment = images[index];
    const key = index + ':' + attachment.source;
    const figure = format.imageCache?.get(key) || renderAnswerImage(attachment);
    format.imageCache?.set(key, figure);
    holder.append(figure);
  }
  target.replaceChildren(template.content);
}
