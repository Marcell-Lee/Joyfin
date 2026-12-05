const guideKey = 'inkfin-guest-guide-v1';
const stepCount = 5;
export const guideQuote = '故将真事隐去';
export const guideExplanation = '开篇说，作者把亲历的真事藏进了故事里。紧接着出现的名字“甄士隐”，读起来就像“真事隐”。';
export const exampleQuestion = '为什么要把真事藏起来？';
// Captured from the real model response in the tutorial acceptance run.
export const exampleReply = '原文只写了“因曾历过一番梦幻之后，故将真事隐去”，并没有直接说明“为什么”要藏。能确定的只是：作者把亲历的一段往事隐去、藏进故事里，紧接着又用“甄士隐”这个名字暗示“真事隐”。\n\n至于避祸、忏悔、有意朦胧等具体原因，都是后人的推测，不是这句原文明说的。阅读时可先抓住“历过梦幻—隐去真事—假语村言”这层开篇安排。';
const introExplanation = '把亲历的真事藏进故事里。';
const stepLabel = step => `第 ${step} 步 / 共 ${stepCount} 步`;
const cursorMarkup = '<i class="guest-demo-cursor" aria-hidden="true"></i>';

export function createGuestGuide({ onReplay, input, updateComposer }) {
  let state = { step: 1, replay: false };
  try {
    const saved = JSON.parse(localStorage.getItem(guideKey));
    if (Number.isInteger(saved?.step) && saved.step >= 0 && saved.step <= stepCount) state = saved;
  } catch {}

  const intro = document.createElement('dialog');
  intro.className = 'guest-intro';
  intro.setAttribute('aria-label', '认识鱼悦读');
  intro.innerHTML = `
    <p class="guest-guide-progress">${stepLabel(1)}</p>
    <div class="guest-intro-demo">
      <div class="guest-intro-page">
        <p class="guest-intro-fade guest-intro-fade-top" aria-hidden="true">第一回　甄士隐梦幻识通灵<br>贾雨村风尘怀闺秀</p>
        <div class="guest-intro-reading">
          <p>此开卷第一回也。作者自云：因曾历过一番梦幻之后，<button class="guest-intro-quote" type="button" aria-expanded="false" aria-controls="guest-intro-chat">${guideQuote}<span class="guest-intro-pointer" aria-hidden="true">${cursorMarkup}</span></button>，而借“通灵”之说，撰此《石头记》一书也。</p>
        </div>
        <p class="guest-intro-fade guest-intro-fade-bottom" aria-hidden="true">故曰“甄士隐”云云。但书中所记何事何人？</p>
      </div>
      <aside id="guest-intro-chat" class="guest-intro-chat" aria-label="伴读聊天" aria-hidden="true">
        <header class="fish-chat-head"></header>
        <div class="fish-message fish-arrive">
          <div class="fish-bubble"><p>${introExplanation}</p></div>
        </div>
      </aside>
    </div>
    <p class="visually-hidden" role="status"></p>
    <p class="guest-intro-copy">读书遇到难懂的句子，点正文里的虚线查看解读。</p>
    <div class="guest-guide-actions">
      <button type="button" data-next autofocus>下一步</button>
      <button type="button" data-skip>跳过引导</button>
    </div>`;
  const fish = document.getElementById('fish-avatar');
  const introQuote = intro.querySelector('.guest-intro-quote');
  const introPointer = intro.querySelector('.guest-intro-pointer');
  const introChat = intro.querySelector('.guest-intro-chat');
  const introStatus = intro.querySelector('[role="status"]');
  if (fish) {
    introChat.querySelector('.fish-chat-head').prepend(fish.content.cloneNode(true));
    introChat.querySelector('.fish-message').prepend(fish.content.cloneNode(true));
  }
  let introRevealTimer;

  function revealIntroChat() {
    clearTimeout(introRevealTimer);
    if (!intro.open || !introChat.hasAttribute('aria-hidden')) return;
    introChat.removeAttribute('aria-hidden');
    introQuote.setAttribute('aria-expanded', 'true');
    introStatus.textContent = introExplanation;
  }

  function openIntro() {
    introChat.setAttribute('aria-hidden', 'true');
    introPointer.hidden = false;
    introQuote.setAttribute('aria-expanded', 'false');
    introStatus.textContent = '';
    intro.showModal();
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) revealIntroChat();
    else introRevealTimer = setTimeout(revealIntroChat, 1500);
  }

  introQuote.onclick = () => {
    introPointer.hidden = true;
    revealIntroChat();
  };

  const card = document.createElement('aside');
  card.className = 'guest-guide-card';
  card.setAttribute('aria-label', '首次阅读引导');
  card.hidden = true;
  card.innerHTML = `
    <p class="guest-guide-progress" aria-live="polite"></p>
    <p data-copy></p>
    <div class="guest-guide-actions">
      <button type="button" data-next>确定</button>
      <button type="button" data-quote hidden>打开「${guideQuote}」的解析</button>
      <button type="button" data-skip>跳过引导</button>
    </div>`;

  const spotlight = document.createElement('div');
  spotlight.className = 'guest-guide-spotlight';
  spotlight.setAttribute('aria-hidden', 'true');
  spotlight.hidden = true;
  spotlight.innerHTML = `
    <svg width="100%" height="100%" focusable="false">
      <mask id="guest-guide-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
        <rect width="100%" height="100%" fill="white"/>
        <g data-spotlight-holes fill="black"></g>
      </mask>
      <rect width="100%" height="100%" mask="url(#guest-guide-mask)" class="guest-guide-shade"/>
    </svg>
    <span class="guest-guide-pointer" hidden>${cursorMarkup}</span>`;
  const holes = spotlight.querySelector('[data-spotlight-holes]');
  const pointer = spotlight.querySelector('.guest-guide-pointer');

  const form = input.closest('form');
  const composer = document.createElement('aside');
  composer.className = 'guest-fish-hint';
  composer.setAttribute('aria-label', '首次阅读引导');
  composer.hidden = true;
  composer.innerHTML = `
    <p class="guest-guide-progress">${stepLabel(5)}</p>
    <p>还想知道什么？在这里接着问。</p>
    <p>示例问题会展示预存回复。自己提问时，问题、原句和必要对话会发送给 AI。</p>
    <div class="guest-guide-actions">
      <button type="button" data-example>${exampleQuestion}</button>
      <button type="button" data-skip>跳过引导</button>
    </div>`;
  form.before(composer);
  const example = composer.querySelector('[data-example]');
  example.onclick = () => {
    if (!input.value.trim()) input.value = exampleQuestion;
    input.focus();
    updateComposer();
  };
  document.body.append(intro, spotlight, card);

  let page = 'shelf';
  let target;
  let openQuote;
  let getQuoteRects;
  let quoteMissing = false;
  let focusAfterRender = false;
  let keyboardNavigation = false;
  let frame;
  document.addEventListener('keydown', event => {
    if (event.key === 'Tab' || event.key === 'Enter' || event.key === ' ') keyboardNavigation = true;
  }, true);
  document.addEventListener('pointerdown', () => { keyboardNavigation = false; }, true);
  const next = card.querySelector('[data-next]');
  const quote = card.querySelector('[data-quote]');
  const copy = card.querySelector('[data-copy]');
  const progress = card.querySelector('.guest-guide-progress');
  const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
  const orderedBounds = rects => ({
    left: Math.min(...rects.map(rect => rect.left)),
    top: Math.min(...rects.map(rect => rect.top)),
    right: Math.max(...rects.map(rect => rect.right)),
    bottom: Math.max(...rects.map(rect => rect.bottom)),
  });

  function save(step, replay = state.replay) {
    state = { step, replay };
    try { localStorage.setItem(guideKey, JSON.stringify(state)); }
    catch {}
  }

  function placeCard(rect, preferBeside = false) {
    const { clientWidth: width, clientHeight: height } = document.documentElement;
    const beside = preferBeside && rect.right + 12 + card.offsetWidth <= width - 12;
    const left = beside ? rect.right + 12 : rect.left;
    const below = rect.bottom + 12 + card.offsetHeight <= height - 12;
    const top = beside ? rect.top + 8 : below ? rect.bottom + 12 : rect.top - card.offsetHeight - 12;
    card.style.setProperty('--guest-card-left', `${clamp(left, 12, width - card.offsetWidth - 12)}px`);
    card.style.setProperty('--guest-card-top', `${clamp(top, 12, height - card.offsetHeight - 12)}px`);
  }

  function showLight(rects, withPointer = false) {
    const { clientWidth: width, clientHeight: height } = document.documentElement;
    const visible = rects.filter(rect => rect.right - rect.left > 1 && rect.bottom - rect.top > 1 &&
      rect.bottom > 0 && rect.right > 0 && rect.top < height && rect.left < width);
    if (!visible.length) {
      spotlight.hidden = true;
      pointer.hidden = true;
      return null;
    }
    const inset = withPointer ? 4 : 3;
    holes.replaceChildren(...visible.map(rect => {
      const region = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      const left = Math.max(0, rect.left - inset);
      const top = Math.max(0, rect.top - inset);
      region.setAttribute('x', String(left));
      region.setAttribute('y', String(top));
      region.setAttribute('width', String(Math.min(width, rect.right + inset) - left));
      region.setAttribute('height', String(Math.min(height, rect.bottom + inset) - top));
      region.setAttribute('rx', withPointer ? '5' : '9');
      return region;
    }));
    spotlight.hidden = false;
    pointer.hidden = !withPointer;
    if (withPointer) {
      const first = visible[0];
      pointer.style.left = `${clamp(first.left + (first.right - first.left) * .64, 3, width - 26)}px`;
      pointer.style.top = `${clamp(first.top + (first.bottom - first.top) * .52, 0, height - 26)}px`;
    }
    return orderedBounds(visible);
  }

  function position() {
    frame = undefined;
    card.removeAttribute('data-anchored');
    if (page === 'shelf' && state.step === 2 && target) {
      placeCard(target.getBoundingClientRect(), true);
      card.setAttribute('data-anchored', '');
    }
    if (page === 'reader' && state.step === 3) {
      const region = showLight(getQuoteRects?.() ?? [], true);
      if (region) {
        placeCard(region);
        card.setAttribute('data-anchored', '');
      }
    } else if (page === 'reader' && state.step === 5 && !composer.hidden) {
      showLight([orderedBounds([composer.getBoundingClientRect(), form.getBoundingClientRect()])]);
    } else {
      showLight([]);
    }
  }

  function refresh() {
    if (frame == null) frame = requestAnimationFrame(position);
  }

  window.addEventListener('resize', refresh);
  document.addEventListener('scroll', refresh, { capture: true, passive: true });
  window.visualViewport?.addEventListener('resize', refresh);
  window.visualViewport?.addEventListener('scroll', refresh);
  new ResizeObserver(renderComposer).observe(form);
  new ResizeObserver(refresh).observe(card);

  function renderComposer() {
    const stage = page === 'reader' && state.step === 5;
    const visible = stage && form.getBoundingClientRect().height > 0;
    composer.hidden = !visible;
    if (stage) card.hidden = visible;
    refresh();
  }

  function render() {
    target?.classList.toggle('guest-guide-target', page === 'shelf' && state.step === 2);
    if (page === 'shelf' && state.step === 1 && !intro.open) openIntro();
    else if (intro.open && (state.step !== 1 || page !== 'shelf')) {
      clearTimeout(introRevealTimer);
      intro.close();
    }
    const step = state.step;
    card.hidden = !(page === 'shelf' && step === 2 || page === 'reader' && step >= 3);
    card.dataset.step = String(step);
    progress.textContent = stepLabel(step);
    if (step === 2) copy.textContent = '点开《红楼梦》，我们从第一回读起。';
    if (step === 3) copy.textContent = openQuote ? '点点虚线，看看这句话的解读。'
      : quoteMissing ? '这处解析暂时无法定位。可以跳过引导，继续阅读。' : '正在打开第一回…';
    if (step === 4) copy.textContent = '这里是原句的解读。以后读到难懂的地方，都可以这样点开看。';
    if (step === 5) copy.textContent = '打开伴读聊天，继续追问。';
    quote.hidden = step !== 3 || !openQuote;
    next.hidden = step !== 4;
    renderComposer();
    if (focusAfterRender) {
      const control = step === 2 ? target : step === 4 ? next : step === 5 && !composer.hidden ? example
        : step === 3 && !quote.hidden ? quote : null;
      if (control) {
        focusAfterRender = false;
        control.focus({ preventScroll: true });
      }
    }
  }

  function finish(restoreFocus = true) {
    const movedFromGuide = intro.contains(document.activeElement) || card.contains(document.activeElement) ||
      composer.contains(document.activeElement) || document.activeElement === document.body;
    save(0, false);
    focusAfterRender = false;
    render();
    if (restoreFocus && movedFromGuide) {
      (page === 'reader' ? document.querySelector('foliate-view') : target)?.focus({ preventScroll: true });
    }
  }
  intro.querySelector('[data-next]').onclick = () => {
    save(2);
    focusAfterRender = true;
    render();
  };
  intro.addEventListener('cancel', event => { event.preventDefault(); finish(); });
  for (const node of [intro, card, composer]) node.querySelector('[data-skip]').onclick = () => finish();
  quote.onclick = () => openQuote?.();
  next.onclick = () => {
    save(5);
    focusAfterRender = true;
    render();
  };

  return {
    get step() { return state.step; },
    get replaying() { return state.replay; },
    shelf(bookTarget) {
      page = 'shelf';
      target?.classList.remove('guest-guide-target');
      target = bookTarget;
      if (state.step >= 3) save(2);
      render();
    },
    leavePage() { page = ''; render(); },
    startBook() {
      const guided = state.step >= 2;
      if (state.step === 2) save(3);
      page = 'reader';
      openQuote = undefined;
      getQuoteRects = undefined;
      quoteMissing = false;
      render();
      return guided;
    },
    anchor(action, getRects) {
      if (state.step !== 3) return;
      if (!openQuote && keyboardNavigation) focusAfterRender = true;
      openQuote = action;
      getQuoteRects = getRects;
      render();
    },
    refresh,
    missingAnchor() {
      if (state.step < 3) return;
      if (state.step > 3) save(3);
      quoteMissing = true;
      openQuote = undefined;
      getQuoteRects = undefined;
      render();
    },
    explanationShown() {
      if (state.step === 5) {
        render();
        return;
      }
      if (state.step !== 3) return;
      save(4);
      focusAfterRender = true;
      render();
    },
    questionSent() {
      if (state.step === 5) finish(false);
    },
    replay() {
      save(1, true);
      onReplay();
    },
  };
}
