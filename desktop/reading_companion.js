'use strict';

const corgiRemarks = [
  '假如参考文献是一群羊，第一个跑丢的肯定是 DOI。',
  '我梦见公式里的变量出来散步，最后是下标把它们一只只领回家的。',
  '短腿的好处是，坐下看论文的时候离脚注比较近。',
  '我申请把「毛茸茸」作为一个新的评价指标。审稿狗还没回我。',
  '如果摘要能摇尾巴，结论写得最明确的那段应该摇得最快。',
  '今天的一小段也算进展。以一个柯基的步幅来看，已经走了很远。',
  '读到生词先留个脚印，等下一段走回来再看。',
  '图表里的坐标轴比我腿长多了，先看它们各自在量什么。',
  '真想给每个缩写发块名牌，上面写着它第一次出现在哪。',
  '我能坐住一整页。再长的话，大概需要一颗小饼干。',
  '要是引文能闻出来，综述应该是图书馆加一点咖啡的味道。',
  '公式里最有耐心的是等号，两边都愿意等。',
  '假如散步也有消融实验，去掉零食那一组我就不报名了。',
  '看见特别整齐的图例，我总怀疑作者也认真收拾过书桌。',
  '我刚数了一下，这页里「然而」后面藏着好几处转折。',
  '读不进去的时候先翻一张图，我也习惯先闻闻再走。',
];
const corgiGreetings = ['我在这儿。打开一篇论文，一起读吧。','我先在书桌边趴好，你慢慢挑今天的论文。','今天想读哪一篇？我陪你从第一页坐一会儿。','打开论文就好，先看一段也行。'];
const corgiStarts = [
  page => `翻到第 ${page} 页了。这一页若有句子值得留住，可以顺手加个批注。`,
  () => '我陪你一起读。遇到难啃的段落，可以先看看图和图注。',
  () => '今天先读到一个能用自己的话讲出来的要点吧。',
  () => '读到实验时我给你记个小提醒，先找对照组，再看结果。',
  () => '我坐好了。要是读到一句很关键的话，给它留个颜色吧。',
];
const corgiQuestions = [
  page => `如果第 ${page} 页只能留一条批注，你会选哪句话？`,
  () => '这段是在提出假设、交代方法，还是解释结果？',
  () => '如果换一个数据集，作者这段结论还能成立吗？',
  () => '这一页最值得回头对照的是正文、图表，还是参考文献？',
  () => '这里有没有一个你想先记下来、稍后再查的术语？',
  () => '把当前段落改写成一句不用术语的话，你会怎么说？',
];
const companion = {next:480000, greetingAt:null, messages:0, timeout:null, weather:null, weatherRequest:null,
  decks:new Map(), action:null, focusOffered:false};

function corgiLine(lines) {
  let deck = companion.decks.get(lines);
  if (!deck?.items.length) {
    const items = [...lines];
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [items[i],items[j]] = [items[j],items[i]];
    }
    if (items.length > 1 && items.at(-1) === deck?.last) [items[0],items[items.length - 1]] = [items.at(-1),items[0]];
    deck = {items, last:null};
    companion.decks.set(lines, deck);
  }
  deck.last = deck.items.pop();
  return typeof deck.last === 'function' ? deck.last(state.page) : deck.last;
}

function setCompanion(open) {
  $('companion-panel').hidden = !open;
  $('companion-toggle').setAttribute('aria-expanded', String(open));
  if (open) dismissCompanionBubble();
}

function dismissCompanionBubble() {
  clearTimeout(companion.timeout);
  $('companion-bubble').hidden = true;
  companion.action = null;
}

function resetCompanion() {
  dismissCompanionBubble();
  companion.greetingAt = performance.now() + 3200;
  companion.next = (reading.options.bubble_interval || 10)*60000;
  companion.noteOffered = false;
  companion.messages = 0;
  companion.focusOffered = false;
}

function applyCompanionPreferences() {
  const enabled = reading.options.companion;
  $('bubble-interval').value = reading.options.bubble_interval || 10;
  $('companion-bubbles-enabled').checked = reading.options.companion_bubbles !== false;
  $('companion-bubbles-enabled').disabled = !enabled;
  $('weather-city').value = reading.options.weather_city || '';
  $('weather-city').disabled = !enabled;
  $('companion-weather').title = reading.options.weather_city ? '查看设置的城市天气' : '先在阅读外观里设置城市';
  if (!enabled || !reading.options.companion_bubbles) dismissCompanionBubble();
}

function positionCompanionBubble() {
  const bubble = $('companion-bubble');
  if (bubble.hidden) return;
  const anchor = $('companion-toggle');
  const corner = reading.immersive || !anchor.offsetHeight;
  bubble.classList.toggle('companion-corner', corner);
  if (!corner) placeGlassBubble(bubble, anchor, $('release-bubble'));
}

function closeCompanionLater() {
  const bubble = $('companion-bubble');
  if (bubble.matches(':hover, :focus-within')) companion.timeout = setTimeout(closeCompanionLater, 3500);
  else dismissCompanionBubble();
}

function companionMessage(message, kind, bubble, action=null) {
  $('companion-message').textContent = message;
  if (!bubble || !reading.options.companion || !reading.options.companion_bubbles ||
      !$('companion-panel').hidden || state.view !== 'reader' || document.querySelector('dialog[open]')) return;
  clearTimeout(companion.timeout);
  $('companion-bubble-title').textContent = '墨墨 · ' + kind;
  $('companion-bubble-message').textContent = message;
  companion.action = action;
  $('companion-bubble-actions').hidden = !action;
  if (action) $('companion-accept').textContent = action.label;
  $('companion-bubble').hidden = false;
  positionCompanionBubble();
  companion.timeout = setTimeout(closeCompanionLater, 18000);
  return true;
}

function offerCompanionAction(date = new Date()) {
  if (!state.paper || !$('companion-bubble').hidden || !$('companion-panel').hidden) return;
  const hour = date.getHours();
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2,'0')).join('-');
  if ((hour >= 21 || hour < 6) && reading.options.theme !== 'night' && reading.options.companion_night_offer !== day) {
    if (companionMessage('夜深了，要把阅读界面调成夜间模式吗？', '阅读建议', true,
      {label:'开启夜间模式', run:() => changeReadingPreference('theme', 'night')})) {
      reading.options.companion_night_offer = day;
      call('reading_preference', 'companion_night_offer', day).catch(console.error);
    }
  } else if (!companion.noteOffered && reading.notes.length >= 5 && reading.elapsed > 180000) {
    companion.noteOffered = Boolean(companionMessage('这篇论文已有 ' + reading.notes.length + ' 条标注，要整理成阅读笔记吗？','阅读建议',true,
      {label:'整理笔记',run:noteOptions}));
  } else if (!companion.focusOffered && reading.elapsed >= 12 * 60000 && !reading.immersive &&
      !reading.comparing && reading.tools) {
    companion.focusOffered = Boolean(companionMessage('读了好一会儿。要进沉浸阅读，把正文放大一些吗？', '阅读建议', true,
      {label:'进入沉浸阅读', run:() => setImmersive(true)}));
  }
}

function localCompanionMessage(turn) {
  const section = state.paper?.outline?.filter(item => item.page <= state.page).at(-1)?.title;
  if (turn % 3 === 1 && state.paper) {
    return [section ? '「' + section.trim().slice(0, 52) + '」这一节。' + corgiLine(corgiQuestions) :
      corgiLine(corgiQuestions), '聊这篇论文'];
  }
  if (turn % 3 === 2 && !reading.options.weather_city) {
    return [corgiLine(readingTips), '读书小提示'];
  }
  return [corgiLine(corgiRemarks), '碎碎念'];
}

async function showCompanionWeather(bubble = false) {
  const city = reading.options.weather_city;
  const paper = state.paper;
  if (!city) {
    setCompanion(false);
    openStudioDialog($('appearance-dialog'), $('companion-toggle'));
    $('weather-city').focus();
    return;
  }
  if (companion.weatherRequest) return;
  if (!bubble) $('companion-message').textContent = '让我瞧瞧窗外是什么天气…';
  try {
    if (companion.weather?.city !== city || Date.now() >= companion.weather.expires) {
      companion.weatherRequest = call('companion_weather');
      const data = await companion.weatherRequest;
      companion.weather = {city, data, expires:Date.now() + 20 * 60000};
    }
    if (paper !== state.paper || city !== reading.options.weather_city || !reading.options.companion ||
        state.view !== 'reader') return;
    const {city:name, celsius, condition} = companion.weather.data;
    companionMessage(name + '现在约 ' + celsius + ' °C' + (condition ? '，' + condition : '') +
      (bubble ? '。我先在你旁边找个舒服的位置。' : '。天气数据来自 Open-Meteo。'), '窗外天气 · Open-Meteo', bubble);
  } catch (error) {
    if (paper !== state.paper || city !== reading.options.weather_city || state.view !== 'reader') return;
    if (bubble) companionMessage(...localCompanionMessage(companion.messages - 1), true);
    else $('companion-message').textContent = problem(error);
  } finally { companion.weatherRequest = null; }
}

function nextCompanionMessage(bubble = false) {
  const turn = companion.messages++;
  if (turn % 3 === 2 && reading.options.weather_city) return showCompanionWeather(bubble);
  const [message, kind] = localCompanionMessage(turn);
  companionMessage(message, kind, bubble);
}

function tickReading() {
  const now = performance.now();
  const delta = Math.min(1500, now - reading.tick);
  reading.tick = now;
  if (state.view !== 'reader' || !state.modelState || document.hidden || !reading.options.companion) return;
  const ready = !document.querySelector('dialog[open],.crop-layer') && !state.asking && !state.range &&
    !reading.immersive && !document.activeElement?.matches('textarea,input,[contenteditable]');
  if (ready && !reading.paused && reading.options.companion_bubbles) {
    if (companion.greetingAt === null) companion.greetingAt = now + 2800;
    if (now >= companion.greetingAt) {
      companion.greetingAt = Infinity;
      if (state.paper) {
        companionMessage(corgiLine(corgiStarts), '开始阅读', true);
      } else {
        companionMessage(corgiLine(corgiGreetings), '打个招呼', true);
      }
    }
  }
  if (!state.paper || !document.hasFocus() || reading.paused) return;
  reading.elapsed += delta;
  const elapsed = Math.floor(reading.elapsed / 1000);
  $('reading-clock').textContent = String(Math.floor(elapsed / 60)).padStart(2, '0') + ':' + String(elapsed % 60).padStart(2, '0');
  const periods = Math.floor(reading.elapsed / (60000 * reading.options.minutes));
  if (periods > reading.reminded && ready) {
    reading.reminded = periods;
    companion.next = Math.max(companion.next, reading.elapsed + 180000);
    const reminder = '已经读了 ' + Math.floor(elapsed / 60) + ' 分钟。起来伸个懒腰，我帮你守着这一页。';
    companionMessage(reminder, '休息提醒', true);
    if (!reading.options.companion_bubbles) toast(reminder);
  } else if (reading.options.companion_bubbles && reading.elapsed >= companion.next && ready && !companion.action) {
    companion.next = reading.elapsed + (reading.options.bubble_interval || 10) * 60000;
    nextCompanionMessage(true);
  } else if (reading.options.companion_bubbles && ready) {
    offerCompanionAction();
  }
}

function initReadingCompanion() {
  bind('companion-bubbles-enabled', 'change', event => changeReadingPreference('companion_bubbles', event.target.checked));
  bind('weather-city', 'change', event => changeReadingPreference('weather_city', event.target.value.trim()));
  bind('companion-toggle', 'click', () => setCompanion($('companion-panel').hidden));
  bind('companion-close', 'click', () => setCompanion(false));
  bind('companion-bubble-close', 'click', dismissCompanionBubble);
  bind('companion-decline', 'click', dismissCompanionBubble);
  bind('companion-accept', 'click', async () => {
    const action = companion.action;
    if (!action) return;
    dismissCompanionBubble();
    await action.run();
  });
  bind('companion-tip', 'click', () => nextCompanionMessage());
  bind('companion-weather', 'click', () => showCompanionWeather());
  bind('companion-pause', 'click', () => {
    reading.paused = !reading.paused;
    $('companion-pause').textContent = reading.paused ? '继续计时' : '暂停计时';
    $('companion-message').textContent = reading.paused ? '我趴一会儿，想继续时再叫我。' : '我回来帮你计时了，慢慢读。';
  });
  bind('companion-form', 'submit', event => {
    event.preventDefault();
    const input = $('companion-question');
    const question = input.value.trim();
    if (!question || state.asking) return;
    input.value = '';
    setCompanion(false);
    return askFromReader(question);
  });
}
