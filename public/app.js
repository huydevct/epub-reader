import { api, $ } from './util.js';
import { openBook, closeBook, fileUrl } from './reader.js';
import { applyTheme } from './settings.js';

function show(view) {
  for (const el of document.querySelectorAll('.view')) el.hidden = el.id !== view;
}

async function route() {
  const id = /^#\/book\/([0-9a-f]+)$/.exec(location.hash)?.[1];
  await closeBook();
  try {
    if (id) {
      show('reader');
      await openBook(id);
    } else {
      document.title = 'Tủ sách';
      await renderLibrary();
      show('library');
    }
  } catch (e) {
    if (e.status === 401) return showLogin();
    show('library');
    setStatus(e.message, true);
  }
}

function showLogin() {
  show('login');
  $('password').focus();
}

function setStatus(message, isError = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', isError);
}

function bookItem(book) {
  const li = document.createElement('li');
  li.className = 'book';
  const link = document.createElement('a');
  link.href = `#/book/${book.id}`;
  const cover = document.createElement('div');
  cover.className = 'cover';
  if (book.cover) {
    const img = document.createElement('img');
    img.src = fileUrl(book.id, book.cover);
    img.alt = '';
    img.loading = 'lazy';
    cover.append(img);
  } else {
    const name = document.createElement('span');
    name.textContent = book.title;
    cover.append(name);
  }
  const title = document.createElement('h2');
  title.textContent = book.title;
  link.append(cover, title);
  if (book.author) {
    const author = document.createElement('p');
    author.textContent = book.author;
    link.append(author);
  }
  const state = document.createElement('p');
  if (book.progress) {
    const bar = document.createElement('progress');
    bar.max = 100;
    bar.value = book.progress.percent;
    bar.setAttribute('aria-label', 'Đã đọc');
    link.append(bar);
    state.textContent = `Đọc tiếp · ${Math.round(book.progress.percent)}%`;
  } else {
    state.textContent = 'Chưa đọc';
  }
  link.append(state);
  const remove = document.createElement('button');
  remove.className = 'quiet';
  remove.textContent = 'Xoá';
  remove.setAttribute('aria-label', `Xoá ${book.title}`);
  remove.onclick = async () => {
    if (!confirm(`Xoá "${book.title}" và vị trí đang đọc khỏi mọi thiết bị?`)) return;
    try {
      await api(`/api/books/${book.id}`, { method: 'DELETE' });
      await renderLibrary();
    } catch (e) { fail(e); }
  };
  li.append(link, remove);
  return li;
}

async function renderLibrary() {
  const books = await api('/api/books');
  $('books').replaceChildren(...books.map(bookItem));
}

function fail(e) {
  if (e.status === 401) showLogin();
  else setStatus(e.message, true);
}

let uploading = false;
async function upload(files) {
  if (uploading || !files.length) return;
  uploading = true;
  $('pick').disabled = true;
  const errors = [];
  let last;
  try {
    for (const file of files) {
      setStatus(`Đang thêm ${file.name}…`);
      try {
        if (!/\.epub$/i.test(file.name)) throw new Error('không phải file EPUB.');
        last = await api('/api/books', { method: 'POST', headers: { 'Content-Type': 'application/epub+zip' }, body: file });
      } catch (e) {
        if (e.status === 401) return showLogin();
        errors.push(`${file.name}: ${e.message}`);
      }
    }
    setStatus(errors.join('\n'), errors.length > 0);
    // One book means "read this now"; with several, let the reader choose.
    if (files.length === 1 && last) location.hash = `#/book/${last.id}`;
    else await renderLibrary();
  } catch (e) {
    fail(e);
  } finally {
    uploading = false;
    $('pick').disabled = false;
  }
}

$('pick').onclick = () => $('file').click();
$('file').onchange = () => {
  const files = [...$('file').files];
  $('file').value = '';
  upload(files);
};

const dragsFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
addEventListener('dragover', (e) => {
  if (!dragsFiles(e)) return;
  e.preventDefault();
  if (!$('library').hidden) document.body.classList.add('dragging');
});
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
addEventListener('drop', (e) => {
  if (!dragsFiles(e)) return;
  e.preventDefault();
  document.body.classList.remove('dragging');
  if (!$('library').hidden) upload([...e.dataTransfer.files]);
});

$('login-form').onsubmit = async (e) => {
  e.preventDefault();
  $('login-error').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: JSON.stringify({ password: $('password').value }) });
    $('password').value = '';
    await route();
  } catch (err) { $('login-error').textContent = err.message; }
};
$('logout').onclick = async () => {
  try { await api('/api/logout', { method: 'POST' }); showLogin(); } catch (e) { fail(e); }
};
addEventListener('session-expired', showLogin);
addEventListener('hashchange', route);
applyTheme();
route();
