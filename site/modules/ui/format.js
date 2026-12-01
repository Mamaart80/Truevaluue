// Formatage commun à toutes les vues. Les espaces insécables évitent qu'un
// « % » ou un « pts » se retrouve seul en fin de ligne (changelog, entrée 004).

import { dateFmt } from '../i18n.js';

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export const NBSP = '\u00a0';
// `Number.isFinite(+null)` est vrai : rejeter null/vide explicitement.
const isN = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(+v);
export const f1 = (v) => (isN(v) ? (+v).toFixed(1).replace('.', ',') : '—');
export const pct = (v) => (isN(v) ? `${f1(v)}${NBSP}%` : '—');
export const pval = (v) => (isN(v) ? (+v).toFixed(3).replace('.', ',') : '—');
export const int = (v) => (isN(v) ? new Intl.NumberFormat('fr-FR').format(v) : '—');
export const sg = (v) => (isN(v) ? `${v > 0 ? '+' : ''}${f1(v)}${NBSP}pts` : '—');
export const ro = (v) => (isN(v) ? `${v > 0 ? '+' : ''}${f1(v)}${NBSP}%` : '—');

export function time(raw) {
  if (!raw) return '—';
  const d = new Date(raw);
  if (!Number.isNaN(d.getTime())) return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  return String(raw).slice(11, 16) || '—';
}

export function fd(ms) {
  if (ms === null || ms === undefined || ms === '' || !Number.isFinite(+ms)) return '—';
  return dateFmt(+ms, { weekday: 'long', day: 'numeric', month: 'long' });
}

export function tag(level) {
  return { fort: 'f', moyen: 'm', faible: 'l', limite: 'l' }[String(level || '').toLowerCase()] || 'l';
}

export function bar(label, value, color = 'var(--ac)', width = null) {
  const w = width ?? Math.max(0, Math.min(100, Number(value) || 0));
  return `<div class="bar"><i style="width:${w}%;background:${color}"></i></div>`;
}

export function fresh(ageS, seuilS = 600) {
  if (!Number.isFinite(ageS)) return '<span>fraîcheur inconnue</span>';
  const cls = ageS > seuilS ? ' class="wa"' : '';
  return `<span${cls}>${ageS > seuilS ? '⚠ ' : ''}il y a ${Math.round(ageS / 60)} min</span>`;
}

// État des sources affiché sur les écrans qui consomment des données v2.
export function sourceBanner(sources) {
  const list = Array.isArray(sources) ? sources : Array.isArray(sources?.sources) ? sources.sources : [];
  const down = list.filter((s) => s.etat === 'panne');
  const late = list.filter((s) => s.etat === 'retard');
  let html = '';
  if (down.length) html += `<div class="bn down" role="alert">Source en panne : ${down.map((s) => esc(s.nom)).join(', ')}. Les chiffres peuvent être incomplets.</div>`;
  if (late.length) html += `<div class="bn warn">Source en retard : ${late.map((s) => esc(s.nom)).join(', ')}.</div>`;
  return html;
}

export const FOOT = '<p class="foot">Outil d’analyse statistique · 18+ · aucun gain garanti · non affilié à Betfair ni Polymarket.</p>';
export const skeleton = () => '<div class="st" aria-hidden="true"></div><div class="st" aria-hidden="true"></div><p class="sm">Chargement…</p>';
export const errorState = (message) => `<div class="bn down" role="alert">${esc(message || 'Erreur réseau.')}</div><button type="button" class="cta s" data-retry="1">Réessayer</button>${FOOT}`;
export const emptyState = (message = 'Aucun résultat pour ce filtre.') => `<p class="mu">${esc(message)}</p>${FOOT}`;
