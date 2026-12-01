// Deux niveaux de feuilles : le détail (#sh) et les réglages de suivi (#fcard),
// qui s'ouvrent par-dessus le détail sans le fermer (changelog, entrée 007).

import { translateHtml } from '../i18n.js';

let lastFocus = null;
let cardFocus = null;

function onEscape(e) {
  if (e.key !== 'Escape') return;
  if (document.body.classList.contains('fo')) return closeCard();
  if (document.body.classList.contains('o')) closeSheet();
}

export function initSheet() {
  document.getElementById('ov')?.addEventListener('click', closeSheet);
  document.getElementById('fo')?.addEventListener('click', closeCard);
  document.addEventListener('keydown', onEscape);
}

export function openSheet(html, { label = 'Détail' } = {}) {
  const sheet = document.getElementById('sh');
  if (!sheet) return;
  if (!document.body.classList.contains('o')) lastFocus = document.activeElement;
  sheet.innerHTML = `<div class="grab"></div>${translateHtml(html)}`;
  sheet.setAttribute('aria-label', label);
  document.body.classList.add('o');
  sheet.scrollTop = 0;
  sheet.focus({ preventScroll: true });
}

export function closeSheet() {
  if (document.body.classList.contains('fo')) closeCard();
  document.body.classList.remove('o');
  lastFocus?.focus?.({ preventScroll: true });
  lastFocus = null;
}

export function isSheetOpen() {
  return document.body.classList.contains('o');
}

export function openCard(html, { label = 'Réglages du suivi' } = {}) {
  const card = document.getElementById('fcard');
  if (!card) return;
  if (!document.body.classList.contains('fo')) cardFocus = document.activeElement;
  card.innerHTML = `<div class="grab"></div>${translateHtml(html)}`;
  card.setAttribute('aria-label', label);
  document.body.classList.add('fo');
  card.scrollTop = 0;
  card.focus({ preventScroll: true });
}

export function closeCard() {
  document.body.classList.remove('fo');
  cardFocus?.focus?.({ preventScroll: true });
  cardFocus = null;
}
