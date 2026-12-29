import { $ } from './util.js';

// Kept per device: a comfortable size on a phone differs from one on a PC.
const KEY = 'reader-settings';
const dark = matchMedia('(prefers-color-scheme: dark)').matches;
export const settings = { size: 100, theme: dark ? 'dark' : 'light' };
try { Object.assign(settings, JSON.parse(localStorage.getItem(KEY)) ?? {}); } catch { /* use defaults */ }

export function applyTheme() {
  document.documentElement.dataset.theme = settings.theme;
  document.querySelector('meta[name=theme-color]').content =
    getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  $('size').textContent = `${settings.size}%`;
  for (const b of $('themes').children) b.setAttribute('aria-pressed', b.dataset.theme === settings.theme);
}

export function onSettingsChange(callback) {
  const change = (patch) => {
    Object.assign(settings, patch);
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* private mode */ }
    applyTheme();
    callback();
  };
  $('smaller').onclick = () => change({ size: Math.max(70, settings.size - 10) });
  $('larger').onclick = () => change({ size: Math.min(220, settings.size + 10) });
  $('themes').onclick = (e) => { if (e.target.dataset.theme) change({ theme: e.target.dataset.theme }); };
}

/** Styles placed inside the book page, on top of the book's own. */
export function bookCss() {
  const css = getComputedStyle(document.documentElement);
  const v = (name) => css.getPropertyValue(name).trim();
  const recolor = settings.theme === 'light' ? '' : `
    body * { color: inherit !important; background-color: transparent !important; border-color: ${v('--line')} !important; }`;
  return `
    html { font-size: ${17 * settings.size / 100}px !important; background: ${v('--bg')} !important; color: ${v('--fg')} !important;
      -webkit-text-size-adjust: 100%; text-size-adjust: 100%; color-scheme: ${settings.theme === 'dark' ? 'dark' : 'light'}; overflow-x: hidden; }
    body { background: transparent !important; color: inherit !important; box-sizing: border-box !important; width: auto !important;
      max-width: 46rem !important; margin: 0 auto !important; padding: 1.2rem clamp(1rem, 4vw, 2.5rem) 2rem !important; overflow-wrap: break-word; }
    ${recolor}
    a[href] { color: ${v('--accent')} !important; }
    img, svg, video { max-width: 100% !important; height: auto !important; }
    pre { white-space: pre !important; overflow-wrap: normal !important; word-wrap: normal !important; overflow-x: auto !important; max-width: 100%;
      background-color: ${v('--soft')} !important; padding-right: .8em !important; }
    pre code { white-space: inherit !important; overflow-wrap: normal !important; }
    .reader-table { overflow-x: auto; max-width: 100%; }
    .reader-table th, .reader-table td { min-width: 7em; overflow-wrap: break-word; }
    .reader-next { margin: 3rem 0 0; text-align: center; }
    .reader-next button { font: 1rem system-ui, sans-serif; min-height: 44px; padding: 0 1.4rem; border-radius: 8px; cursor: pointer;
      border: 1px solid ${v('--accent')} !important; background: transparent; color: ${v('--accent')} !important; }`;
}
