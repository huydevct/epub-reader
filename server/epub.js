import path from 'node:path/posix';
import { unzipSync, strFromU8 } from 'fflate';
import { XMLParser } from 'fast-xml-parser';

const MAX_UNPACKED = 600 * 1024 * 1024;
// Font obfuscation is allowed by the EPUB spec and is not DRM.
const FONT_OBFUSCATION = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'];

export class EpubError extends Error {}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
});

const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const text = (v) => String((v && typeof v === 'object' ? v['#text'] : v) ?? '').trim();

function decode(href) {
  try { return decodeURIComponent(href); } catch { return href; }
}

/** Reads an EPUB and returns its files plus the metadata the reader needs. */
export function parseEpub(buffer) {
  let total = 0;
  let files;
  try {
    files = unzipSync(buffer, {
      filter: (f) => {
        if (f.name.endsWith('/')) return false;
        total += f.originalSize;
        if (total > MAX_UNPACKED) throw new EpubError('Sách quá lớn sau khi giải nén.');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof EpubError) throw e;
    throw new EpubError('File không phải EPUB hợp lệ hoặc đã bị hỏng.');
  }

  const has = (name) => Object.hasOwn(files, name);
  for (const name of Object.keys(files)) {
    if (name.startsWith('/') || /[\\\0]/.test(name) || name.split('/').includes('..')) {
      throw new EpubError('File EPUB chứa đường dẫn không an toàn.');
    }
  }
  const xml = (name) => {
    if (!has(name)) throw new EpubError(`File EPUB thiếu ${name}.`);
    try { return parser.parse(strFromU8(files[name])); }
    catch { throw new EpubError(`Không đọc được ${name} trong file EPUB.`); }
  };

  if (has('META-INF/encryption.xml')) {
    const entries = list(xml('META-INF/encryption.xml').encryption?.EncryptedData);
    if (entries.some((e) => !FONT_OBFUSCATION.includes(e.EncryptionMethod?.['@Algorithm']))) {
      throw new EpubError('Sách có khoá bản quyền (DRM) nên không mở được.');
    }
  }

  const opfPath = decode(list(xml('META-INF/container.xml').container?.rootfiles?.rootfile)[0]?.['@full-path'] ?? '');
  const pkg = xml(opfPath).package ?? {};
  const base = path.dirname(opfPath);
  const resolve = (href) => path.join(base, decode(String(href ?? '').split('#')[0]));

  const items = list(pkg.manifest?.item).map((i) => ({
    id: i['@id'],
    path: resolve(i['@href']),
    type: i['@media-type'] ?? '',
    props: (i['@properties'] ?? '').split(/\s+/),
  })).filter((i) => has(i.path));
  const byId = new Map(items.map((i) => [i.id, i]));

  const spine = list(pkg.spine?.itemref)
    .map((r) => byId.get(r['@idref']))
    .filter(Boolean)
    .map((i) => ({ path: i.path, size: files[i.path].length }));
  if (!spine.length) throw new EpubError('File EPUB không có nội dung để đọc.');

  const coverId = list(pkg.metadata?.meta).find((m) => m['@name'] === 'cover')?.['@content'];
  const isImage = (i) => i?.type.startsWith('image/');
  const cover = [
    items.find((i) => i.props.includes('cover-image')),
    byId.get(coverId),
    items.find((i) => isImage(i) && /cover/i.test(i.path)),
  ].find(isImage);

  const toc = items.find((i) => i.props.includes('nav'))
    ?? byId.get(pkg.spine?.['@toc'])
    ?? items.find((i) => i.type === 'application/x-dtbncx+xml');

  return {
    files,
    meta: {
      title: text(list(pkg.metadata?.title)[0]) || 'Không có tiêu đề',
      author: list(pkg.metadata?.creator).map(text).filter(Boolean).join(', '),
      cover: cover?.path ?? null,
      toc: toc?.path ?? null,
      spine,
    },
  };
}
