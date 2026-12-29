// Draws a PDF as a column of pages. A position is "this far into that page".
const VENDOR = '/vendor/pdfjs/';
const MAX_PIXELS = 16e6;   // the largest canvas iOS will draw

let lib;
async function load() {
  lib ??= await import(`${VENDOR}legacy/build/pdf.min.mjs`);
  lib.GlobalWorkerOptions.workerSrc = `${VENDOR}legacy/build/pdf.worker.min.mjs`;
  return lib;
}

export async function openPdf(url, box, zoom) {
  const task = (await load()).getDocument({
    url, cMapUrl: `${VENDOR}cmaps/`, standardFontDataUrl: `${VENDOR}standard_fonts/`,
    wasmUrl: `${VENDOR}wasm/`, iccUrl: `${VENDOR}iccs/`,
  });
  const doc = await task.promise;
  const first = (await doc.getPage(1)).getViewport({ scale: 1 });
  const pages = Array.from({ length: doc.numPages }, () => {
    const el = document.createElement('div');
    // Assumed to be shaped like page 1 until it is drawn.
    el.style.aspectRatio = `${first.width} / ${first.height}`;
    return el;
  });
  box.replaceChildren(...pages);

  async function draw(el) {
    if (el.job) return;
    const job = el.job = {};
    try {
      const page = await doc.getPage(pages.indexOf(el) + 1);
      if (el.job !== job) return;
      const size = page.getViewport({ scale: 1 });
      el.style.aspectRatio = `${size.width} / ${size.height}`;
      const sharp = el.clientWidth / size.width * Math.min(devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: Math.min(sharp, Math.sqrt(MAX_PIXELS / (size.width * size.height))) });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      job.render = page.render({ canvas, viewport });
      await job.render.promise;
      if (el.job === job) el.replaceChildren(canvas);
    } catch (e) {
      if (e.name !== 'RenderingCancelledException') console.error(e);
      if (el.job === job) el.job = null;   // try again the next time it scrolls into view
    }
  }

  function clear(el) {
    el.job?.render?.cancel();
    el.job = null;
    el.replaceChildren();
  }

  // Only pages near the screen keep a canvas; a long book would run out of memory otherwise.
  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) (e.isIntersecting ? draw : clear)(e.target);
  }, { root: box, rootMargin: '100% 0px' });

  function layout() {
    const width = Math.min(box.clientWidth, 900) * zoom() / 100;
    observer.disconnect();
    for (const el of pages) {
      clear(el);
      el.style.width = `${width}px`;
      observer.observe(el);
    }
  }
  layout();

  return {
    count: pages.length,
    layout,
    show(page, offset = 0) {
      const el = pages[Math.min(page, pages.length - 1)];
      box.scrollTop = el.offsetTop + offset * el.offsetHeight;
    },
    measure() {
      const top = box.scrollTop;
      let page = pages.findIndex((el) => el.offsetTop + el.offsetHeight > top + 1);
      if (page < 0) page = pages.length - 1;
      const offset = top > 0 ? (top - pages[page].offsetTop) / pages[page].offsetHeight : 0;
      const atEnd = top + box.clientHeight >= box.scrollHeight - 1;
      const percent = atEnd ? 100 : Math.min(100, Math.max(0, (page + offset) / pages.length * 100));
      return { chapter: page, block: 0, offset, percent };
    },
    destroy() {
      observer.disconnect();
      pages.forEach(clear);
      box.replaceChildren();
      task.destroy();
    },
  };
}
