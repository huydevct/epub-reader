import { api, $ } from './util.js';
import { bookCss, onSettingsChange, settings } from './settings.js';
import { openPdf } from './pdf.js';

const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,pre,tr,img,svg,figcaption,blockquote,dt,dd,div';
const SAVE_DELAY = 800;
const frame = $('frame');
const reader = $('reader');
const sheets = $('pdf');

let state = null;   // the open book; null when the library is showing
let saveTimer = 0;
let loadId = 0;     // identifies the newest navigation; older ones give up

const base = (id) => `/content/${id}/`;
export const fileUrl = (id, path) => base(id) + path.split('/').map(encodeURIComponent).join('/');

export async function openBook(id) {
  const mine = ++loadId;
  $('reader-title').textContent = '';
  $('percent').textContent = '';
  $('reader-error').textContent = '';
  $('toc').replaceChildren();
  frame.classList.add('loading');

  const book = await api(`/api/books/${id}`);
  if (mine !== loadId) return;
  state = { book, chapter: -1, doc: null, blocks: [], position: null, seenAt: book.progress?.updatedAt ?? 0, dirty: false };
  document.title = book.title;
  $('reader-title').textContent = book.title;
  const isPdf = book.format === 'pdf';
  $('toc-toggle').hidden = $('toc').hidden = isPdf;
  if (isPdf) return openPdfBook(book, mine);
  await Promise.all([
    buildToc(),
    goTo(book.progress?.chapter ?? 0, { position: book.progress }),
  ]);
}

async function openPdfBook(book, mine) {
  sheets.hidden = false;
  let pdf;
  try {
    pdf = await openPdf(fileUrl(book.id, 'book.pdf'), sheets, () => settings.size);
  } catch (e) {
    if (mine !== loadId) return;
    $('reader-error').textContent = e.name === 'PasswordException'
      ? 'File PDF có mật khẩu nên không mở được.' : 'Không mở được file PDF này.';
    return;
  }
  if (mine !== loadId) return pdf.destroy();
  state.pdf = pdf;
  await goTo(book.progress?.chapter ?? 0, { position: book.progress });
}

export async function closeBook() {
  if (!state) return;
  const saving = save();
  loadId++;
  state.pdf?.destroy();
  sheets.hidden = true;
  state = null;
  reader.classList.remove('toc-open');
  $('settings').hidden = true;
  await saving;   // so the library shows the new percentage
}

/** Shows a chapter at a saved position, at an element id, or at its start. */
async function goTo(chapter, { position = null, hash = '' } = {}) {
  const current = state;
  const mine = ++loadId;
  const stale = () => mine !== loadId || state !== current;
  $('reader-error').textContent = '';

  if (current.pdf) {
    current.pdf.show(chapter, position?.offset);
    current.chapter = chapter;
    frame.classList.remove('loading');
    updateChapterUi();
    onScroll();
    return;
  }

  if (chapter !== current.chapter || !current.doc) {
    frame.classList.add('loading');
    current.doc = null;
    const url = fileUrl(current.book.id, current.book.spine[chapter].path);
    let doc = await loadFrame(url, stale);
    if (!stale() && isBroken(doc)) doc = await loadFrame(`${url}?html`, stale);
    if (stale()) return;
    if (!doc?.body) {
      $('reader-error').textContent = 'Không mở được chương này. Kiểm tra kết nối rồi thử lại.';
      current.chapter = chapter;
      updateChapterUi();
      return;
    }
    prepare(doc, chapter);
    await doc.fonts?.ready;
    if (stale()) return;
    current.chapter = chapter;
    current.doc = doc;
    updateChapterUi();
  }

  const target = hash && current.doc.getElementById(hash);
  if (target) target.scrollIntoView();
  else if (position) restore(position);
  else scroller().scrollTop = 0;
  frame.classList.remove('loading');
  onScroll();
}

function loadFrame(url, stale) {
  return new Promise((resolve) => {
    const onLoad = () => {
      let doc = null;
      try { doc = frame.contentDocument; } catch { /* browser error page */ }
      const at = doc?.location;
      // Ignore the load of a page we have already navigated away from.
      if (at && at.pathname + at.search !== new URL(url, location.href).pathname + new URL(url, location.href).search && !stale()) return;
      frame.removeEventListener('load', onLoad);
      resolve(doc);
    };
    frame.addEventListener('load', onLoad);
    // replace() keeps chapter changes out of the browser history, so Back returns to the library.
    frame.contentWindow.location.replace(url);
  });
}

function isBroken(doc) {
  return !doc?.body || !!doc.querySelector('parsererror');
}

function prepare(doc, chapter) {
  // Collected before we add elements, so saved block numbers match on every device.
  state.blocks = [...doc.body.querySelectorAll(BLOCKS)];

  const style = doc.createElement('style');
  style.id = 'reader-style';
  style.textContent = bookCss();
  (doc.head ?? doc.documentElement).append(style);

  for (const table of doc.querySelectorAll('table')) {
    if (table.parentElement.closest('table')) continue;
    const wrap = doc.createElement('div');
    wrap.className = 'reader-table';
    table.replaceWith(wrap);
    wrap.append(table);
  }

  if (chapter < state.book.spine.length - 1) {
    const box = doc.createElement('nav');
    box.className = 'reader-next';
    const button = doc.createElement('button');
    button.textContent = 'Phần tiếp theo →';
    button.addEventListener('click', () => step(1));
    box.append(button);
    doc.body.append(box);
  }

  doc.addEventListener('scroll', onScroll, { passive: true });
  doc.addEventListener('click', onBookClick);
  doc.addEventListener('keydown', onKey);
}

function onBookClick(e) {
  closePanels();
  const link = e.target.closest?.('a');
  const href = link?.getAttribute('href') ?? link?.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
  if (!href) return;
  e.preventDefault();
  follow(new URL(href, link.baseURI));
}

function follow(url) {
  if (url.origin === location.origin && url.pathname.startsWith(base(state.book.id))) {
    const place = locate(url);
    if (place) goTo(place.chapter, { hash: place.hash });
  } else if (['http:', 'https:', 'mailto:'].includes(url.protocol)) {
    open(url.href, '_blank', 'noopener,noreferrer');
  }
}

function safeDecode(s) { try { return decodeURIComponent(s); } catch { return s; } }

function locate(url) {
  const path = safeDecode(url.pathname.slice(base(state.book.id).length));
  const chapter = state.book.spine.findIndex((s) => s.path === path);
  return chapter < 0 ? null : { chapter, hash: safeDecode(url.hash.slice(1)) };
}

const scroller = () => state.doc.scrollingElement ?? state.doc.documentElement;

function chapterFraction() {
  const s = scroller();
  const room = s.scrollHeight - s.clientHeight;
  return room > 1 ? Math.min(1, Math.max(0, s.scrollTop / room)) : 1;
}

function percent() {
  const sizes = state.book.spine.map((s) => s.size);
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  const before = sizes.slice(0, state.chapter).reduce((a, b) => a + b, 0);
  return Math.min(100, (before + sizes[state.chapter] * chapterFraction()) / total * 100);
}

/**
 * A position is "this far into that block", not a pixel offset, so it lands on
 * the same sentence after a font-size change or on a different screen.
 */
function measure() {
  let block = 0;
  let offset = 0;
  let found = false;
  if (scroller().scrollTop > 0) {
    for (let i = 0; i < state.blocks.length; i++) {
      const r = state.blocks[i].getBoundingClientRect();
      if (!r.height) continue;
      if (r.top > 1) {
        // The top edge is in a gap: snap to the block that follows it.
        if (!found) block = i;
        break;
      }
      if (r.bottom > 1) { block = i; offset = -r.top / r.height; found = true; }
    }
  }
  return { chapter: state.chapter, block, offset, percent: percent() };
}

function restore({ block, offset }) {
  const el = state.blocks[block];
  if (!el || (block === 0 && offset === 0)) { scroller().scrollTop = 0; return; }
  const r = el.getBoundingClientRect();
  scroller().scrollTop += r.top + offset * r.height;
}

let queued = false;
function onScroll() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if (!(state?.doc || state?.pdf) || relayout) return;
    const next = state.pdf ? state.pdf.measure() : measure();
    const old = state.position;
    $('percent').textContent = `${Math.round(next.percent)}%`;
    if (state.pdf) {
      state.chapter = next.chapter;
      updateChapterUi();
      $('percent').textContent = `${next.chapter + 1} / ${state.pdf.count} · ${Math.round(next.percent)}%`;
    }
    if (old && old.chapter === next.chapter && old.block === next.block && Math.abs(old.offset - next.offset) < 0.001) return;
    state.position = next;
    state.dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_DELAY);
  });
}

async function save() {
  clearTimeout(saveTimer);
  const s = state;
  if (!s?.dirty || !s.position) return;
  s.dirty = false;
  try {
    const saved = await api(`/api/books/${s.book.id}/progress`, {
      method: 'PUT', body: JSON.stringify(s.position), keepalive: true,
    });
    s.seenAt = Math.max(s.seenAt, saved.updatedAt);
  } catch (e) {
    if (e.status === 401) { dispatchEvent(new Event('session-expired')); return; }
    if (e.status === 404 || e.status === 400) return;
    s.dirty = true;
    if (state === s) saveTimer = setTimeout(save, 5000);
  }
}

/** When this device wakes up, continue from where another device got to. */
async function syncFromServer() {
  const s = state;
  if (!(s?.doc || s?.pdf) || s.dirty) return;
  try {
    const { progress } = await api(`/api/books/${s.book.id}`);
    if (state !== s || s.dirty || !progress || progress.updatedAt <= s.seenAt) return;
    s.seenAt = progress.updatedAt;
    await goTo(progress.chapter, { position: progress });
  } catch { /* offline: keep reading, saving will retry */ }
}

/** Re-applies layout changes while keeping the same sentence at the top. */
let relayout = false;
function keepPlace(change) {
  if (!(state?.doc || state?.pdf)) return;
  const position = state.position;
  relayout = true;
  change?.();
  if (state.pdf) {
    state.pdf.layout();
    if (position) state.pdf.show(position.chapter, position.offset);
  } else if (position) restore(position);
  requestAnimationFrame(() => requestAnimationFrame(() => { relayout = false; }));
}

const chapterCount = () => (state.book.format === 'pdf' ? state.pdf?.count ?? 0 : state.book.spine.length);

function step(by) {
  const next = state.chapter + by;
  if (next >= 0 && next < chapterCount()) goTo(next);
}

function onKey(e) {
  if (!state || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === 'Escape') closePanels();
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
}

function closePanels() {
  reader.classList.remove('toc-open');
  $('settings').hidden = true;
  $('settings-toggle').setAttribute('aria-expanded', 'false');
}

function updateChapterUi() {
  const { chapter } = state;
  $('prev').disabled = chapter <= 0;
  $('next').disabled = chapter >= chapterCount() - 1;
  markToc();
}

function markToc() {
  const { chapter, entries } = state;
  if (!entries) return;
  for (const { a } of entries) {
    a.removeAttribute('aria-current');
    a.closest('li').classList.remove('open');
  }
  // Pages without their own entry belong to the last one before them.
  const at = Math.max(...entries.map((e) => e.chapter).filter((c) => c <= chapter));
  const match = entries.find((e) => e.chapter === at);
  $('reader-title').textContent = match ? match.a.textContent : state.book.title;
  if (!match) return;
  match.a.setAttribute('aria-current', 'true');
  for (let li = match.a.closest('li'); li; li = li.parentElement.closest('li')) li.classList.add('open');
  match.a.scrollIntoView({ block: 'nearest' });
}

async function buildToc() {
  const s = state;
  if (!s.book.toc) return;
  let source;
  const url = new URL(fileUrl(s.book.id, s.book.toc), location.href);
  try {
    const res = await fetch(url);
    if (!res.ok) return;
    const text = await res.text();
    source = new DOMParser().parseFromString(text, 'application/xml');
    if (source.querySelector('parsererror')) source = new DOMParser().parseFromString(text, 'text/html');
  } catch { return; }   // the book is still readable without a table of contents
  if (state !== s) return;

  const kids = (el, name) => [...el.children].filter((c) => c.localName === name);
  const clean = (el) => el?.textContent.replace(/\s+/g, ' ').trim() ?? '';
  const readNav = (ol) => kids(ol, 'li').map((li) => {
    const label = kids(li, 'a')[0] ?? kids(li, 'span')[0];
    return { text: clean(label), href: label?.getAttribute('href'), items: kids(li, 'ol').flatMap(readNav) };
  });
  const readNcx = (el) => kids(el, 'navPoint').map((p) => ({
    text: clean(kids(p, 'navLabel')[0]), href: kids(p, 'content')[0]?.getAttribute('src'), items: readNcx(p),
  }));

  const ncx = source.getElementsByTagName('navMap')[0];
  const navs = [...source.getElementsByTagName('nav')];
  const nav = navs.find((n) => /\btoc\b/.test(n.getAttribute('epub:type') ?? '')) ?? navs[0];
  const items = ncx ? readNcx(ncx) : nav ? kids(nav, 'ol').flatMap(readNav) : [];

  s.entries = [];
  const render = (list) => {
    const ol = document.createElement('ol');
    for (const item of list) {
      const li = document.createElement('li');
      const place = item.href && locate(new URL(item.href, url));
      const label = document.createElement(place ? 'a' : 'span');
      label.textContent = item.text;
      if (place) {
        label.href = '#';
        label.onclick = (e) => {
          e.preventDefault();
          reader.classList.remove('toc-open');
          goTo(place.chapter, { hash: place.hash });
        };
        s.entries.push({ a: label, chapter: place.chapter });
      } else {
        li.className = 'open';
      }
      li.append(label);
      if (item.items.length) li.append(render(item.items));
      ol.append(li);
    }
    return ol;
  };
  $('toc').replaceChildren(render(items));
  if (s.chapter >= 0) markToc();
}

$('back').onclick = () => { location.hash = '#/'; };
$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('scrim').onclick = closePanels;
$('toc-toggle').onclick = () => {
  const wide = matchMedia('(min-width: 1024px)').matches;
  reader.classList.toggle(wide ? 'toc-closed' : 'toc-open');
};
$('settings-toggle').onclick = () => {
  $('settings').hidden = !$('settings').hidden;
  $('settings-toggle').setAttribute('aria-expanded', String(!$('settings').hidden));
};
onSettingsChange(() => keepPlace(() => {
  if (state.doc) state.doc.getElementById('reader-style').textContent = bookCss();
}));
sheets.addEventListener('scroll', onScroll, { passive: true });
sheets.addEventListener('click', closePanels);
new ResizeObserver(() => keepPlace()).observe(frame);
addEventListener('keydown', onKey);
addEventListener('pagehide', save);
document.addEventListener('visibilitychange', () => (document.hidden ? save() : syncFromServer()));
