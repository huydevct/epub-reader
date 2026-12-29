export const $ = (id) => document.getElementById(id);

export async function api(url, options) {
  let res;
  try { res = await fetch(url, options); }
  catch { throw new Error('Không kết nối được máy chủ.'); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error ?? `Lỗi ${res.status}`), { status: res.status });
  return body;
}
