// Toast court en haut de l'écran (changelog, entrée 001).
import { t } from '../i18n.js';

let timer = null;

export function toast(message) {
  const el = document.getElementById('ts');
  if (!el) return;
  el.textContent = t(message);
  el.classList.add('on');
  clearTimeout(timer);
  timer = setTimeout(() => el.classList.remove('on'), 1800);
}
