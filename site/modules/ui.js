// Composants d'interface minimaux : notifications éphémères et dialogue
// modal (glossaire, confirmations). Le détail des objets se fait en pleine
// page via les routes (#/...), pas en feuille superposée.

import { t, translateHtml } from './i18n.js';

export function toast(message) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.textContent = t(message);
  root.replaceChildren(el);
  requestAnimationFrame(() => el.classList.add('on'));
  setTimeout(() => {
    el.classList.remove('on');
    setTimeout(() => el.remove(), 250);
  }, 2600);
}

let lastFocused = null;

export function openDialog(html, label = 'Dialogue') {
  const root = document.getElementById('sheet-root');
  if (!root) return;
  lastFocused = document.activeElement;
  root.innerHTML = `<div class="overlay" data-action="close-dialog"></div>
    <section class="dialog" role="dialog" aria-modal="true" aria-label="${t(label)}" tabindex="-1">
      <button type="button" class="icon-btn dialog-close" data-action="close-dialog" aria-label="Fermer">✕</button>
      ${translateHtml(html)}
    </section>`;
  root.querySelector('.dialog')?.focus({ preventScroll: true });
}

export function closeDialog() {
  const root = document.getElementById('sheet-root');
  if (root) root.innerHTML = '';
  if (lastFocused && typeof lastFocused.focus === 'function') {
    lastFocused.focus({ preventScroll: true });
  }
}

export function dialogOpen() {
  return Boolean(document.getElementById('sheet-root')?.children.length);
}

export function initKeyboard() {
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dialogOpen()) closeDialog();
  });
  document.getElementById('sheet-root')?.addEventListener('click', (e) => {
    if (e.target?.dataset?.action === 'close-dialog') closeDialog();
  });
}
