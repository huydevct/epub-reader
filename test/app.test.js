import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { createApp } from '../server/app.js';

function epub(extra = {}, drop = []) {
  const files = {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>',
    'OPS/book.opf': `<package xmlns:dc="x"><metadata><dc:title>Sách &amp; thử</dc:title><dc:creator>An</dc:creator></metadata>
      <manifest><item id="n" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
      <item id="a" href="ch%201.xhtml" media-type="application/xhtml+xml"/>
      <item id="c" href="c.png" media-type="image/png" properties="cover-image"/></manifest>
      <spine><itemref idref="a"/></spine></package>`,
    'OPS/nav.xhtml': '<html/>', 'OPS/ch 1.xhtml': '<html><body><p>Xin chào</p></body></html>', 'OPS/c.png': 'png', ...extra,
  };
  for (const d of drop) delete files[d];
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));
}

async function start(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'epub-test-'));
  const server = createApp({ dataDir, password: 'bí mật', secret: 's' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.closeAllConnections(); server.close(); await fs.rm(dataDir, { recursive: true }); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const login = (password) => fetch(`${url}/api/login`, { method: 'POST', body: JSON.stringify({ password }) });
  const cookie = (await login('bí mật')).headers.get('set-cookie').split(';')[0];
  const call = (p, o = {}) => fetch(url + p, { ...o, headers: { cookie } });
  return { url, login, call, dataDir };
}

test('adds a book and serves its content with scripts disabled', async (t) => {
  const { call } = await start(t);
  const res = await call('/api/books', { method: 'POST', body: epub() });
  assert.equal(res.status, 201);
  const book = await res.json();
  assert.equal(book.title, 'Sách & thử');
  assert.equal(book.author, 'An');
  assert.equal(book.cover, 'OPS/c.png');
  assert.deepEqual(book.spine.map((s) => s.path), ['OPS/ch 1.xhtml']);
  const chapter = await call(`/content/${book.id}/OPS/ch%201.xhtml`);
  assert.match(await chapter.text(), /Xin chào/);
  assert.match(chapter.headers.get('content-security-policy'), /script-src 'none'/);
});

test('keeps the reading position, also when the same file is added again', async (t) => {
  const { call } = await start(t);
  const { id } = await (await call('/api/books', { method: 'POST', body: epub() })).json();
  const p = { chapter: 0, block: 3, offset: 0.5, percent: 42 };
  assert.equal((await call(`/api/books/${id}/progress`, { method: 'PUT', body: JSON.stringify(p) })).status, 200);
  await call('/api/books', { method: 'POST', body: epub() });
  const books = await (await call('/api/books')).json();
  assert.equal(books.length, 1);
  const { updatedAt, ...saved } = books[0].progress;
  assert.deepEqual(saved, p);
  assert.ok(updatedAt > 0);
});

test('adds a PDF, keeps its page, and serves the viewer', async (t) => {
  const { call } = await start(t);
  const res = await call(`/api/books?name=${encodeURIComponent('Sổ tay.pdf')}`, { method: 'POST', body: '%PDF-1.7 test' });
  assert.equal(res.status, 201);
  const book = await res.json();
  assert.equal(book.format, 'pdf');
  assert.equal(book.title, 'Sổ tay');
  const file = await call(`/content/${book.id}/book.pdf`);
  assert.equal(file.headers.get('content-type'), 'application/pdf');
  const p = { chapter: 120, block: 0, offset: 0.2, percent: 50 };
  assert.equal((await call(`/api/books/${book.id}/progress`, { method: 'PUT', body: JSON.stringify(p) })).status, 200);
  for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    const script = await call(`/vendor/pdfjs/legacy/build/${name}`);
    assert.equal(script.status, 200, name);
    assert.match(script.headers.get('content-type'), /javascript/);
  }
  assert.equal((await call('/vendor/pdfjs/..%2Ffflate%2Fpackage.json')).status, 404);
});

test('rejects an invalid reading position', async (t) => {
  const { call } = await start(t);
  const { id } = await (await call('/api/books', { method: 'POST', body: epub() })).json();
  for (const body of ['{}', 'x', '{"chapter":9,"block":0,"offset":0,"percent":0}']) {
    assert.equal((await call(`/api/books/${id}/progress`, { method: 'PUT', body })).status, 400);
  }
});

test('deletes a book', async (t) => {
  const { call } = await start(t);
  const { id } = await (await call('/api/books', { method: 'POST', body: epub() })).json();
  assert.equal((await call(`/api/books/${id}`, { method: 'DELETE' })).status, 200);
  assert.deepEqual(await (await call('/api/books')).json(), []);
});

test('needs a login for books and their content', async (t) => {
  const { url, call } = await start(t);
  const { id } = await (await call('/api/books', { method: 'POST', body: epub() })).json();
  for (const p of ['/api/books', `/api/books/${id}`, `/content/${id}/OPS/c.png`]) {
    assert.equal((await fetch(url + p)).status, 401);
  }
});

test('blocks password guessing after ten tries', async (t) => {
  const { login } = await start(t);
  for (let i = 0; i < 10; i++) assert.equal((await login('sai')).status, 401);
  assert.equal((await login('bí mật')).status, 429);
});

test('refuses broken, unsafe and DRM-locked files, leaving nothing behind', async (t) => {
  const { call } = await start(t);
  const bad = {
    garbage: Buffer.from('not a zip'),
    noContainer: epub({}, ['META-INF/container.xml']),
    traversal: epub({ '../../evil.txt': 'x' }),
    drm: epub({ 'META-INF/encryption.xml': '<encryption><EncryptedData><EncryptionMethod Algorithm="aes"/></EncryptedData></encryption>' }),
  };
  for (const [name, body] of Object.entries(bad)) {
    assert.equal((await call('/api/books', { method: 'POST', body })).status, 422, name);
  }
  assert.deepEqual(await (await call('/api/books')).json(), []);
});

test('does not serve files outside a book or the public folder', async (t) => {
  const { call } = await start(t);
  const { id } = await (await call('/api/books', { method: 'POST', body: epub() })).json();
  for (const p of [`/content/${id}/..%2Fbook.json`, '/..%2Fpackage.json', '/content/..%2F..%2Fx/y']) {
    assert.equal((await call(p)).status, 404, p);
  }
});
