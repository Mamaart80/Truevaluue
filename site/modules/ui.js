// Composants d'interface minimaux : notifications éphémères et dialogue
// modal (glossaire, confirmations). Le détail des objets se fait en pleine
// page via les routes (#/...), pas en feuille superposée.

import { t, translateHtml, translateText } from './i18n.js';

export function toast(message, kind = 'info', action = null) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const text = translateText(t(message));
  const isError = kind === 'error';
  const el = document.createElement('div');
  el.className = `toast${isError ? ' toast-error' : ''}`;
  el.setAttribute('role', isError ? 'alert' : 'status');
  const label = document.createElement('span');
  label.textContent = text;
  el.appendChild(label);
  let timer = null;
  const dismiss = () => {
    if (timer) clearTimeout(timer);
    if (el.dataset.leaving === '1') return;
    el.dataset.leaving = '1';
    el.classList.remove('on');
    setTimeout(() => el.remove(), 250);
  };
  if (action) {
    const act = document.createElement('a');
    act.className = 'toast-action';
    act.textContent = translateText(t(action.label));
    if (action.href) {
      act.href = action.href;
      if (!action.href.startsWith('#')) {
        act.target = '_blank';
        act.rel = 'noopener';
      }
    } else {
      act.href = '#';
      act.addEventListener('click', (e) => {
        e.preventDefault();
        action.fn?.();
        dismiss();
      });
    }
    el.appendChild(act);
  }
  // Les erreurs et les toasts à action persistent jusqu'à fermeture
  // explicite ; les messages longs affichent un bouton fermer et restent
  // plus longtemps qu'un simple accusé de réception.
  if (isError || action || text.length > 90) {
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.setAttribute('aria-label', t('Fermer'));
    close.textContent = '✕';
    close.addEventListener('click', dismiss, { once: true });
    el.appendChild(close);
  }
  root.replaceChildren(el);
  requestAnimationFrame(() => el.classList.add('on'));
  if (!isError && !action) {
    const duration = Math.min(9000, Math.max(2600, 1200 + text.length * 45));
    timer = setTimeout(dismiss, duration);
  }
}

let lastFocused = null;

export function openDialog(html, label = 'Dialogue') {
  const root = document.getElementById('sheet-root');
  if (!root) return;
  lastFocused = document.activeElement;
  root.innerHTML = `<button type="button" class="overlay" data-action="close-dialog" aria-label="${t('Fermer')}"></button>
    <section class="dialog" role="dialog" aria-modal="true" aria-label="${t(label)}" tabindex="-1">
      <button type="button" class="icon-btn dialog-close" data-action="close-dialog" aria-label="${t('Fermer')}">✕</button>
      ${translateHtml(html)}
    </section>`;
  root.querySelector('.dialog')?.focus({ preventScroll: true });
}

export function closeDialog() {
  const root = document.getElementById('sheet-root');
  if (!root) return;
  const dialog = root.querySelector('.dialog');
  const done = () => {
    root.innerHTML = '';
    if (lastFocused && typeof lastFocused.focus === 'function') {
      lastFocused.focus({ preventScroll: true });
    }
  };
  // Sortie douce (opacity + petit translateY, ease-out) : plus courte que
  // l'entrée. Sans dialogue, fermeture immédiate comme avant.
  const motionOk = typeof matchMedia !== 'function' || !matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (dialog && motionOk) {
    dialog.classList.add('leaving');
    setTimeout(done, 200);
  } else {
    done();
  }
}

export function dialogOpen() {
  return Boolean(document.getElementById('sheet-root')?.children.length);
}

export function initKeyboard() {
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dialogOpen()) closeDialog();
    if (e.key !== 'Tab' || !dialogOpen()) return;
    const dialog = document.querySelector('.dialog');
    if (!dialog) return;
    const focusables = [...dialog.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
    if (!focusables.length) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (active && dialog.contains(active) && !focusables.includes(active)) {
      e.preventDefault();
      if (e.shiftKey) {
        last.focus();
      } else {
        const next = focusables.find((el) => active.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
        (next || first).focus();
      }
      return;
    }
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
  document.getElementById('sheet-root')?.addEventListener('click', (e) => {
    if (e.target?.dataset?.action === 'close-dialog') closeDialog();
  });
}
