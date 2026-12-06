// Échelles et couleurs partagées entre l'Écarts, le Bilan et l'Observatoire.

import { NBSP, f1 } from './format.js';

export const lvl = (n) =>
  n == null ? ['Betfair seul', 'l'] : n >= 4 ? ['Fort', 'f'] : n >= 2 ? ['Moyen', 'm'] : ['Faible', 'l'];
// `Number.isFinite(+null)` est vrai : rejeter null/vide explicitement.
export const isN = (x) => x !== null && x !== undefined && x !== '' && Number.isFinite(+x);
// Teintes sourdes mais distinctes : la couleur porte encore le signal, sans
// saturer les listes ni la carte des écarts.
export const col = (n) =>
  n == null
    ? '#5f6671'
    : n >= 4
      ? '#3d7355'
      : n >= 2
        ? '#457a5c'
        : n >= 0.5
          ? '#4f8066'
          : n >= 0
            ? '#5a7d6a'
            : '#9d5b57';
export const ini = (name) => String(name || '').slice(0, 3).toUpperCase();
export const f3 = (x) => (isN(x) ? (+x).toFixed(3).replace('.', ',') : '—');
export const pl = (br) => (!isN(br) ? '—' : br <= 0.2 ? 'Haute' : br <= 0.23 ? 'Moyenne' : 'Faible');
export const pc = (br) => (!isN(br) ? '#646a76' : br <= 0.2 ? '#39795a' : br <= 0.23 ? '#7c6134' : '#9d5b57');
export const pg = (br) => (isN(br) ? Math.max(5, Math.min(100, Math.round((0.3 - br) / 0.13 * 100))) : 0);
export const tc = (t) => (!isN(t) ? '' : t >= 60 ? 'up' : t >= 52 ? '' : 'dn');
export const bc = (t) => (!isN(t) ? '#646a76' : t >= 60 ? '#39795a' : t >= 52 ? '#7c6134' : '#9d5b57');
export const ro = (x) => (isN(x) ? `${x > 0 ? '+' : ''}${f1(x)}${NBSP}%` : '—');
// Un ROI sur moins de 10 signaux/paris cotés est trop instable pour être affiché.
export const MIN_ROI_STAKED = 10;
export const roiFrom = (o, min = MIN_ROI_STAKED, signals = null) => {
  // `staked` compte les paris cotés (un match = plusieurs marchés) ; `n` est un
  // simple effectif d'observations et ne doit primer que si `staked` est absent.
  const count = signals ?? o?.staked ?? o?.n;
  return (count != null && +count < min) || !isN(o?.staked) || +o.staked < min || !isN(o?.roiPct)
    ? null
    : +o.roiPct;
};
export const RS = Object.freeze({ c: ['Confirmé', 'f'], i: ['Infirmé', 'x'], r: ['Remboursé', 'l'] });
export const ROIN = '<div class="warn">ROI simulé : mise fixe de 1 unité par signal, sur des résultats passés. Très instable sur petit échantillon. Ce n’est pas un gain garanti.</div>';
