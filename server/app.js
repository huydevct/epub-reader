import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { Store } from './store.js';
import { EpubError } from './epub.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const PDFJS = fileURLToPath(new URL('.', import.meta.resolve('pdfjs-dist/package.json')));
const MAX_UPLOAD = 200 * 1024 * 1024;
const YEAR = 365 * 24 * 3600;
const LOGIN_WINDOW = 15 * 60 * 1000;
const LOGIN_TRIES = 10;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.ncx': 'application/xml',
  '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.pdf': 'application/pdf',
};
// wasm-unsafe-eval: pdf.js decodes some scanned-page image formats with WebAssembly.
const APP_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
// Books are untrusted: they may show text, images and fonts but never run code.
const BOOK_CSP = "default-src 'none'; img-src 'self' data:; media-src 'self'; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function readBody(req, limit) {
  const tooBig = () => new HttpError(413, `File quá lớn (tối đa ${Math.floor(limit / 1024 / 1024)} MB).`);
  if (Number(req.headers['content-length']) > limit) throw tooBig();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw tooBig();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  try { return JSON.parse((await readBody(req, 1024 * 1024)).toString()) ?? {}; }
  catch (e) { throw e instanceof HttpError ? e : new HttpError(400, 'Dữ liệu không hợp lệ.'); }
}

const digest = (s) => createHash('sha256').update(String(s)).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));

function validProgress(p, book) {
  return Number.isInteger(p.chapter) && p.chapter >= 0 && p.chapter < (book.spine?.length ?? Infinity)   // PDF page count is only known to the browser
    && Number.isInteger(p.block) && p.block >= 0
    && Number.isFinite(p.offset)
    && Number.isFinite(p.percent) && p.percent >= 0 && p.percent <= 100;
}

export function createApp({ dataDir, password, secret }) {
  const store = new Store(dataDir);
  // Derived from the password, so changing it signs every device out.
  const token = createHmac('sha256', secret).update(password).digest('hex');
  const failures = new Map();

  const cookie = (req, value, maxAge) => {
    const https = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
    return `session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${https ? '; Secure' : ''}`;
  };
  const signedIn = (req) => {
    const value = /(?:^|;\s*)session=([^;]*)/.exec(req.headers.cookie ?? '')?.[1];
    return !!value && same(value, token);
  };

  async function login(req, res) {
    const ip = req.socket.remoteAddress;
    const now = Date.now();
    for (const [key, f] of failures) if (now - f.since > LOGIN_WINDOW) failures.delete(key);
    const f = failures.get(ip) ?? { count: 0, since: now };
    if (f.count >= LOGIN_TRIES) throw new HttpError(429, 'Sai quá nhiều lần. Thử lại sau 15 phút.');
    // Counted before the body is read, so parallel requests cannot slip past.
    f.count++;
    failures.set(ip, f);
    const body = await readJsonBody(req);
    if (!same(body.password ?? '', password)) throw new HttpError(401, 'Mật khẩu không đúng.');
    failures.delete(ip);
    res.setHeader('Set-Cookie', cookie(req, token, YEAR));
    json(res, 200, { ok: true });
  }

  async function sendFile(res, root, rel, headers = {}) {
    const file = path.resolve(root, rel);
    if (!file.startsWith(path.resolve(root) + path.sep)) throw new HttpError(404, 'Không tìm thấy.');
    let data;
    try { data = await fs.readFile(file); }
    catch (e) {
      if (['ENOENT', 'EISDIR', 'ENOTDIR'].includes(e.code)) throw new HttpError(404, 'Không tìm thấy.');
      throw e;
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': data.length,
      ...headers,
    });
    res.end(data);
  }

  function json(res, status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); }
    catch { throw new HttpError(400, 'Đường dẫn không hợp lệ.'); }
    if (pathname.includes('\0')) throw new HttpError(400, 'Đường dẫn không hợp lệ.');
    const [, area, ...rest] = pathname.split('/');
    const { method } = req;

    if (area === 'vendor' && rest[0] === 'pdfjs' && method === 'GET') {
      // The CSP here is the one the pdf.js worker runs under.
      return sendFile(res, PDFJS, rest.slice(1).join('/'), {
        'Content-Security-Policy': APP_CSP, 'Cache-Control': 'private, max-age=86400',
      });
    }

    if (area !== 'api' && area !== 'content') {
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Không hỗ trợ.');
      return sendFile(res, PUBLIC, pathname === '/' ? 'index.html' : pathname.slice(1), {
        'Content-Security-Policy': APP_CSP, 'Cache-Control': 'no-cache',
      });
    }

    if (area === 'api' && rest[0] === 'login' && method === 'POST') return login(req, res);
    if (!signedIn(req)) throw new HttpError(401, 'Cần đăng nhập.');

    if (area === 'content') {
      const dir = store.dir(rest[0]);
      if (!dir || method !== 'GET') throw new HttpError(404, 'Không tìm thấy.');
      const rel = rest.slice(1).join('/');
      const headers = { 'Content-Security-Policy': BOOK_CSP, 'Cache-Control': 'private, max-age=86400' };
      if (/\.(x?html?|xml)$/i.test(rel)) {
        // EPUB chapters are XHTML; the client asks for lenient HTML when one is malformed.
        headers['Content-Type'] = url.searchParams.has('html')
          ? 'text/html; charset=utf-8' : 'application/xhtml+xml';
      }
      return sendFile(res, path.join(dir, 'content'), rel, headers);
    }

    const [resource, id, action] = rest;
    if (resource === 'logout' && method === 'POST') {
      res.setHeader('Set-Cookie', cookie(req, '', 0));
      return json(res, 200, { ok: true });
    }
    if (resource === 'books' && !id) {
      if (method === 'GET') return json(res, 200, await store.list());
      if (method === 'POST') return json(res, 201, await store.add(await readBody(req, MAX_UPLOAD), url.searchParams.get('name') ?? ''));
    }
    if (resource === 'books' && id) {
      const book = await store.get(id);
      if (!book) throw new HttpError(404, 'Không tìm thấy sách.');
      if (!action && method === 'GET') return json(res, 200, book);
      if (!action && method === 'DELETE') { await store.remove(id); return json(res, 200, { ok: true }); }
      if (action === 'progress' && method === 'PUT') {
        const p = await readJsonBody(req);
        if (!validProgress(p, book)) throw new HttpError(400, 'Vị trí đọc không hợp lệ.');
        return json(res, 200, await store.saveProgress(id, p));
      }
    }
    throw new HttpError(404, 'Không tìm thấy.');
  }

  return http.createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    route(req, res).catch((e) => {
      const status = e instanceof HttpError ? e.status : e instanceof EpubError ? 422 : 500;
      if (status === 500) console.error(e);
      if (res.headersSent || res.destroyed) return res.destroy();
      if (!req.complete) res.setHeader('Connection', 'close');
      json(res, status, { error: status === 500 ? 'Lỗi máy chủ.' : e.message });
    });
  });
}
