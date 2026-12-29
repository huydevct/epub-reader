import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { parseEpub } from './epub.js';

const ID = /^[0-9a-f]{20}$/;

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

async function writeJson(file, value) {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value));
  await fs.rename(tmp, file);
}

/**
 * On disk, each book is <dir>/books/<id>/ holding original.epub, book.json,
 * progress.json and content/ (the unpacked EPUB). The id is a hash of the
 * file, so adding the same book again keeps its reading position.
 */
export class Store {
  constructor(dir) { this.books = path.join(dir, 'books'); }

  dir(id) { return ID.test(id) ? path.join(this.books, id) : null; }

  async add(buffer) {
    const id = createHash('sha256').update(buffer).digest('hex').slice(0, 20);
    const existing = await this.get(id);
    if (existing) return existing;

    const { files, meta } = parseEpub(buffer);
    await fs.mkdir(this.books, { recursive: true });
    const tmp = await fs.mkdtemp(path.join(this.books, '.import-'));
    try {
      for (const [name, data] of Object.entries(files)) {
        const target = path.join(tmp, 'content', name);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, data);
      }
      await fs.writeFile(path.join(tmp, 'original.epub'), buffer);
      await writeJson(path.join(tmp, 'book.json'), { id, ...meta, addedAt: Date.now() });
      await fs.rename(tmp, this.dir(id));
    } catch (e) {
      await fs.rm(tmp, { recursive: true, force: true });
      // The same file may have been added by two requests at once.
      const other = await this.get(id);
      if (other) return other;
      throw e;
    }
    return this.get(id);
  }

  async get(id) {
    const dir = this.dir(id);
    const book = dir && await readJson(path.join(dir, 'book.json'));
    if (!book) return null;
    return { ...book, progress: await readJson(path.join(dir, 'progress.json')) };
  }

  async list() {
    let ids;
    try { ids = await fs.readdir(this.books); }
    catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    const books = (await Promise.all(ids.map((id) => this.get(id)))).filter(Boolean);
    const recent = (b) => b.progress?.updatedAt ?? b.addedAt;
    return books.sort((a, b) => recent(b) - recent(a));
  }

  async saveProgress(id, { chapter, block, offset, percent }) {
    const book = await this.get(id);
    if (!book) return null;
    const progress = { chapter, block, offset, percent, updatedAt: Date.now() };
    await writeJson(path.join(this.dir(id), 'progress.json'), progress);
    return progress;
  }

  async remove(id) {
    if (!await this.get(id)) return false;
    await fs.rm(this.dir(id), { recursive: true, force: true });
    return true;
  }
}
