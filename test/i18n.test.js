import assert from 'node:assert/strict';
import test from 'node:test';

import { state } from '../site/modules/state.js';
import { translateHtml, translateText } from '../site/modules/i18n.js';
import { goalMarketLabel } from '../site/modules/core.js';

test('i18n : les écrans récents sont traduits en en/es/ru (aucun reste français)', () => {
  const samples = [
    'Configuration marginale',
    'Chargement de la configuration marginale…',
    'Marché × Ligue : ROI simulé par cellule dès qu’il est calculable (au moins un pari coté) ; « ROI — » seulement quand aucun pari n’est coté dans la cellule. Petit échantillon = ROI très instable, à lire avec le nombre de joués.',
    'Matchs du périmètre',
    'ROI indisponible : aucun pari coté dans ce périmètre, le ROI n’est pas calculable.',
    '<p>12 matchs joués évaluables</p>',
    '<p>Les petits échantillons donnent des taux instables. ≥20 joués est le réglage par défaut.</p>',
    'Message test envoyé : vérifiez votre chat Telegram.',
    'Aucun suivi pour le moment : même activées, les alertes ne partiront pas. Ajoutez un suivi (configuration, marché, ligue ou zone) pour recevoir ses nouveautés.',
  ];
  const prev = state.prefs.lang;
  const frFragments = ['configuration marginale', 'matchs joués', 'Chargement de la', 'démarre à', 'est le réglage', 'vérifiez votre', 'paginés côté', 'Marge : seuls'];
  try {
    for (const lang of ['en', 'es', 'ru']) {
      state.prefs.lang = lang;
      for (const s of samples) {
        const out = s.startsWith('<') ? translateHtml(s) : translateText(s);
        for (const frag of frFragments) {
          assert.ok(!out.includes(frag), `${lang} garde « ${frag} »: ${out}`);
        }
      }
    }
    state.prefs.lang = 'en';
    assert.equal(translateText('Configuration marginale'), 'Marginal configuration');
    assert.equal(translateText(goalMarketLabel('over-under-2-5', 'Over')), 'Over 2.5 goals');
    state.prefs.lang = 'fr';
    assert.equal(goalMarketLabel('over-under-2-5', 'Over'), 'Plus de 2,5 buts');
  } finally {
    state.prefs.lang = prev;
  }
});
