/* eslint-disable no-dupe-keys -- les clés de traduction peuvent être redéfinies, la dernière prévaut */
// Internationalisation : l'anglais est la langue principale et par défaut.
// Les clés sont les libellés français d'origine, ce qui garde le code lisible
// et permet de traduction progressive. Les noms propres ne sont pas traduits.

import { state, saveProfile } from './state.js';

export const LANGS = Object.freeze([
  ['en', 'English'],
  ['fr', 'Français'],
  ['ru', 'Русский'],
  ['es', 'Español'],
]);

export const LOCALES = Object.freeze({ en: 'en-GB', fr: 'fr-FR', ru: 'ru-RU', es: 'es-ES' });

const supported = (code) => {
  const base = String(code || '').toLowerCase().split(/[-_]/)[0];
  return LANGS.some(([c]) => c === base) ? base : null;
};

// Détection : langue du compte Telegram, puis langue du navigateur, puis anglais.
export function detectLang() {
  const tg = window.Telegram?.WebApp?.initDataUnsafe?.user?.language_code;
  const fromTelegram = supported(tg);
  if (fromTelegram) return fromTelegram;
  for (const code of navigator.languages?.length ? navigator.languages : [navigator.language]) {
    const found = supported(code);
    if (found) return found;
  }
  return 'en';
}

export const currentLang = () =>
  state.pf.lang === 'auto' ? detectLang() : supported(state.pf.lang) || 'en';

export const locale = () => LOCALES[currentLang()] || 'en-GB';

export function setLang(lang) {
  state.pf.lang = lang === 'auto' || supported(lang) ? lang : 'auto';
  saveProfile();
}

// Traduction d'une chaîne française, avec interpolation {clé}.
export function t(fr, vars) {
  const table = DICT[currentLang()] || {};
  let out = table[fr] ?? fr;
  if (vars) out = out.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
  return out;
}

export function dateFmt(date, options) {
  return new Date(date).toLocaleDateString(locale(), options);
}

// Traduit le texte d'un fragment HTML sans toucher aux balises ni aux
// attributs : les vues restent écrites en français, l'affichage est traduit.
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function translateHtml(html) {
  const lang = currentLang();
  if (!html || lang === 'fr') return html;
  const entries = Object.entries(DICT[lang] || {}).sort((a, b) => b[0].length - a[0].length);
  return String(html)
    .split(/(<[^>]*>)/g)
    .map((part) => {
      if (part.startsWith('<')) return part;
      let out = part;
      for (const [fr, to] of entries) {
        const re = new RegExp(fr.split('{n}').map(escapeRe).join('(.+?)'), 'g');
        out = out.replace(re, (_m, value) => to.replace('{n}', value ?? ''));
      }
      return out;
    })
    .join('');
}

const WARN_ROI =
  'Simulated ROI: fixed stake of 1 unit per signal, based on past results. Very unstable on small samples. This is not a guaranteed gain.';

const DICT = {
  fr: {}, // identité
  en: {
    'Truevalue — Analyse statistique': 'Truevalue — Statistical analysis',
    'Analyse statistique : Truevalue compare Betfair et Polymarket et suit les résultats. Réservé aux majeurs (18+), à but informatif, sans gain garanti.':
      'Statistical analysis: Truevalue compares Betfair and Polymarket and tracks results. For adults (18+), for information only, with no guaranteed winnings.',
    'Outil d’analyse statistique · 18+ · aucun gain garanti · non affilié à Betfair ni Polymarket.':
      'Statistical analysis tool · 18+ · no guaranteed winnings · not affiliated with Betfair or Polymarket.',
    'Chargement…': 'Loading…', 'Réessayer': 'Retry', 'Aucun résultat pour ce filtre.': 'No results for this filter.',
    'Données indisponibles.': 'Data unavailable.', 'Aucune donnée disponible pour le moment.': 'No data available yet.',
    'Voir les {n} autres': 'See {n} more', 'Afficher les {n} autres': 'Show {n} more',
    'Suivre': 'Follow', 'Suivi ▾': 'Following ▾', 'Suivre ce match': 'Follow this match',
    'Fort': 'High', 'Moyen': 'Medium', 'Faible': 'Low', 'Betfair seul': 'Betfair only',
    'Confirmé': 'Confirmed', 'Infirmé': 'Rejected', 'Remboursé': 'Refunded',
    'Haute': 'High', 'Moyenne': 'Medium', 'Brier': 'Brier', 'Précision': 'Precision', 'ROI simulé': 'Simulated ROI',
    'ROI simulé : mise fixe de 1 unité par signal, sur des résultats passés. Très instable sur petit échantillon. Ce n’est pas un gain garanti.': WARN_ROI,
    'échantillon trop faible': 'sample too small',
    'Scores : ESPN, à défaut la source de données de l’Observatoire.': 'Scores: ESPN, otherwise the Observatoire data source.',
    'Source en panne : {n}. Les chiffres peuvent être incomplets.': 'Source down: {n}. Figures may be incomplete.',
    'Source en retard : {n}.': 'Source delayed: {n}.', 'fraîcheur inconnue': 'freshness unknown',
    'Résultat': 'Result', 'BTTS': 'BTTS', 'Mi-temps': 'Half-time', 'Buts': 'Goals', 'Buts 1,5': 'Goals 1.5', 'Buts 2,5': 'Goals 2.5', 'Buts 3,5': 'Goals 3.5', 'Marché': 'Market',
    'Écarts': 'Gaps', 'Observatoire': 'Observatoire', 'Profil': 'Profile', 'Bilan': 'Review', 'Résultats': 'Results',
    'À propos': 'About', 'Contact': 'Contact', 'Confidentialité': 'Privacy', 'CGU': 'Terms',
    'Glossaire': 'Glossary', 'Actualiser': 'Refresh', 'Mes suivis': 'My follows', 'Alertes': 'Alerts',
    'Écarts · {n}': 'Gaps · {n}', 'Tous': 'All',
    'Prioritaires': 'Priority', 'Plusieurs marchés + Polymarket': 'Several markets + Polymarket',
    'Plusieurs marchés': 'Several markets', 'Sans Polymarket': 'No Polymarket',
    'Autres écarts': 'Other gaps', 'Un seul marché': 'Single market',
    'Aucun écart pour ce filtre.': 'No gaps for this filter.', 'Carte des écarts': 'Gap map',
    'Moyenne ': 'Average ', 'La taille montre la liquidité, la couleur la valeur nette.': 'Size shows liquidity, colour shows net value.',
    '{n} marchés': '{n} markets', 'Marchés': 'Markets', 'Betfair': 'Betfair', 'Polymarket': 'Polymarket',
    'spread': 'spread', 'pas de correspondance Polymarket': 'no Polymarket match',
    'Liquidité': 'Liquidity', 'limitée': 'limited', 'En direct': 'Live', 'Source du score': 'Score source',
    'Prioritaire': 'Priority', 'Aucun marché disponible.': 'No market available.',
    '7 jours': '7 days', '30 jours': '30 days', 'Répartition': 'Breakdown', ' confirmés': ' confirmed',
    'Qui était le plus juste ?': 'Who was most accurate?', 'Mise par signal': 'Stake per signal',
    'Signaux évalués': 'Signals evaluated', 'Signaux clôturés': 'Closed signals',
    'Aucun signal clôturé sur cette période.': 'No closed signals for this period.',
    'Les statistiques globales couvrent tous les signaux ; la liste est filtrée par période.':
      'Overall statistics cover all signals; the list is filtered by period.',
    'Trier :': 'Sort:', 'Date': 'Date', 'Ligue': 'League', 'Signal': 'Signal',
    'Direct · {n}': 'Live · {n}', '♥ Suivis': '♥ Followed', '● En direct': '● Live', 'FT': 'FT', 'En jeu': 'In play',
    'Aucun résultat pour vos matchs suivis. Suivez un match depuis l’onglet Écarts.':
      'No results for your followed matches. Follow a match from the Gaps tab.',
    'Score final': 'Final score', 'Résultat du signal': 'Signal result',
    'Résultat du signal non disponible pour cette source.': 'Signal result unavailable for this source.',
    'Meilleure configuration': 'Best configuration', 'Configurations': 'Configurations', 'Ligues': 'Leagues',
    'Taux': 'Rate', 'ROI': 'ROI', 'Volume': 'Volume', ' signaux · Précision ': ' signals · Precision ',
    'Aucune configuration disponible.': 'No configuration available.', 'Aucune ligue disponible.': 'No league available.',
    'Précision : plus la jauge est pleine, plus les probabilités étaient justes (Brier dans le détail). ROI : simulation à mise fixe sur le passé, instable sur petit échantillon.':
      'Precision: the fuller the gauge, the more accurate the probabilities (Brier in the details). ROI: fixed-stake simulation on past data, unstable on small samples.',
    'ROI affiché à partir de 10 signaux cotés.': 'ROI shown from 10 priced signals.',
    'Plus de 1,5 buts': 'Over 1.5 goals',
    'Plus de 2,5 buts': 'Over 2.5 goals',
    'Plus de 3,5 buts': 'Over 3.5 goals',
    'Moins de 1,5 buts': 'Under 1.5 goals',
    'Moins de 2,5 buts': 'Under 2.5 goals',
    'Moins de 3,5 buts': 'Under 3.5 goals',
    'Moins de 1,5 · Moins de 2,5 · Moins de 3,5 buts': 'Under 1.5 · Under 2.5 · Under 3.5 goals',
    'Plus de 1,5 · Moins de 2,5 · Moins de 3,5 buts': 'Over 1.5 · Under 2.5 · Under 3.5 goals',
    'Plus de 1,5 · Plus de 2,5 · Moins de 3,5 buts': 'Over 1.5 · Over 2.5 · Under 3.5 goals',
    'Plus de 1,5 · Plus de 2,5 · Plus de 3,5 buts': 'Over 1.5 · Over 2.5 · Over 3.5 goals',
    'Profil de buts': 'Goals profile',
    'Matchs de cette ligue': 'Matches in this league',
    'Pas encore de match joué dans cette ligue.': 'No match played in this league yet.',
    'Toutes les dates': 'All dates',
    'À venir': 'Upcoming', 'Joués': 'Played',
    'Toutes': 'All',
    'vérifié': 'verified',
    'Matchs · {n}': 'Matches · {n}',
    'MT': 'HT',
    'marchés': 'markets',
    'À défaut de cote de clôture, le calcul utilise la cote enregistrée lors de la collecte du match.': 'When no closing price is available, the calculation uses the price saved when the match was collected.',
    'ROI indisponible : aucune cote disponible.': 'ROI unavailable: no price available.',
    'Configuration': 'Configuration', 'Ligue': 'League', 'Performance par marché': 'Performance by market',
    'Échantillon faible : à interpréter avec prudence.': 'Small sample: interpret with caution.',
    'Aucune donnée par marché.': 'No market data.', 'Performance par ligue': 'Performance by league',
    ' matchs joués · Précision ': ' matches played · Precision ', 'échantillon faible': 'small sample',
    'Touchez une ligue pour voir ses matchs.': 'Tap a league to see its matches.',
    'Aucune ligue pour cette configuration.': 'No league for this configuration.',
    'À venir · {n}': 'Upcoming · {n}', 'Joués · {n}': 'Played · {n}', 'Aucun match pour ce filtre.': 'No match for this filter.',
    ' matchs joués': ' matches played', 'Configuration introuvable': 'Configuration not found',
    'Ligue introuvable': 'League not found', 'Marché introuvable': 'Market not found',
    ' signaux · Précision ': ' signals · Precision ',
    'Meilleures configurations dans cette ligue': 'Best configurations in this league',
    'Pas encore assez de matchs dans cette ligue.': 'Not enough matches in this league yet.',
    'Configurations classées sur ce marché': 'Configurations ranked on this market',
    'Aucune configuration pour ce marché.': 'No configuration for this market.',
    'Mes suivis': 'My follows', 'Suivez une configuration, un marché, une ligue ou une combinaison (par exemple le marché Buts en Ligue 1). Leurs prochains matchs apparaissent ici.':
      'Follow a configuration, market, league or combination (for example the Goals market in Ligue 1). Their upcoming matches appear here.',
    'Pour commencer': 'To get started', 'Ligue 1': 'Ligue 1', 'Marché Buts': 'Goals market',
    'Buts · Ligue 1': 'Goals · Ligue 1', 'Meilleure configuration': 'Best configuration',
    'Astuce : le bouton Suivre est en haut de chaque fiche (configuration, marché, ligue).':
      'Tip: the Follow button is at the top of each detail sheet (configuration, market, league).',
    'Prochains matchs': 'Upcoming matches', 'Suivis · {n}': 'Following · {n}',
    'Aucun match à venir pour vos suivis.': 'No upcoming matches for your follows.',
    'Touchez la cloche pour régler les notifications d’un suivi.': 'Tap the bell to adjust a follow’s notifications.',
    'Marché d’une configuration': 'Market of a configuration', 'Configuration dans une ligue': 'Configuration in a league',
    'Marché d’une ligue': 'Market of a league', ' joués · ': ' played · ', ' à venir': ' upcoming',
    'Choisissez ce que vous voulez suivre': 'Choose what you want to follow',
    'Marché': 'Market', 'Toutes': 'All',
    'Notifications': 'Notifications', 'Toutes': 'All', 'Perso': 'Custom', 'Aucune': 'None',
    ' matchs à venir concernés': ' upcoming matches affected', ' match à venir concerné': ' upcoming match affected',
    'Choisissez au moins un critère.': 'Choose at least one criterion.',
    'Nouveau match à venir': 'New upcoming match', 'Résultat du match': 'Match result', 'Rappel 1 h avant': 'Reminder 1 h before',
    'Niveau :': 'Level:', 'Moyen +': 'Medium +', 'Fort': 'High',
    'Langue détectée : {n} · Telegram ou navigateur': 'Detected language: {n} · Telegram or browser',
    'Toutes les alertes de ce suivi (10 par jour maximum, tous suivis confondus).':
      'All alerts for this follow (10 per day maximum across all follows).',
    'Le suivi reste dans Mes suivis, sans alerte.': 'The follow stays in My follows, with no alert.',
    'Modifier le suivi': 'Edit follow', 'Enregistrer': 'Save', 'Ne plus suivre': 'Unfollow',
    'Vous ne suivez plus ceci.': 'You no longer follow this.', 'Matchs suivis': 'Followed matches',
    'Suivez un match pour choisir ses marchés et être prévenu quand son écart évolue ou avant le coup d’envoi.':
      'Follow a match to choose its markets and be notified when its gap changes or before kick-off.',
    'Suggestions': 'Suggestions', 'Marchés suivis': 'Followed markets', 'Tous': 'All',
    'Betfair seul': 'Betfair only', 'Écart, nouveaux marchés et résultat. 10 alertes par jour maximum.':
      'Gap, new markets and result. 10 alerts per day maximum.',
    'Le match reste dans vos matchs suivis, sans alerte.': 'The match stays in your followed matches, with no alert.',
    'Valeur nette au-dessus du seuil': 'Net value above threshold',
    'Nouveau marché disponible': 'New market available', 'Correspondance Polymarket trouvée': 'Polymarket match found',
    'Rappel 1 h avant le match': 'Reminder 1 h before the match', 'Seuil :': 'Threshold:', ' pts': ' pts',
    'Suivi ajouté.': 'Follow added.', 'Suivi mis à jour.': 'Follow updated.', 'Match suivi.': 'Match followed.',
    'Suivi mis à jour.': 'Follow updated.', 'Vous ne suivez plus ce match.': 'You no longer follow this match.',
    'Données actualisées.': 'Data refreshed.',
    'Préférences': 'Preferences', 'Langue': 'Language', 'Fuseau horaire': 'Time zone', 'Détecté automatiquement': 'Detected automatically',
    'Auto': 'Auto', 'Clair': 'Light', 'Sombre': 'Dark', 'Français': 'French', 'Russe': 'Russian', 'Espagnol': 'Spanish',
    'Alertes Telegram': 'Telegram alerts', 'Heures calmes': 'Quiet hours', '22 h – 8 h': '10 pm – 8 am',
    'Plafond par jour :': 'Daily cap:', 'Mes suivis': 'My follows', 'Matchs suivis': 'Followed matches',
    'Suivis de l’Observatoire': 'Observatoire follows', 'Informations légales': 'Legal information', "Conditions générales d’utilisation": 'Terms of use',
    'Politique de confidentialité': 'Privacy policy', 'Mentions légales': 'Legal notice', 'Jeu responsable': 'Responsible gambling',
    'Aide': 'Help', 'Contacter le support': 'Contact support', 'Mes données': 'My data', 'Exporter mes données': 'Export my data',
    'Supprimer mes données': 'Delete my data', 'Utilisateur Telegram': 'Telegram user', 'Mode navigateur': 'Browser mode',
    'Compte lié à Telegram': 'Account linked to Telegram', 'Ouvrez l’app depuis Telegram pour lier votre compte': 'Open the app from Telegram to link your account',
    'Texte provisoire, à remplacer par le texte juridique validé.': 'Draft text, to be replaced by approved legal text.',
    'Supprimer mes données ?': 'Delete my data?',
    'Vos suivis, réglages et alertes seront supprimés de cet appareil. Cette action est irréversible.':
      'Your follows, settings and alerts will be deleted from this device. This cannot be undone.',
    'Supprimer définitivement': 'Delete permanently', 'Annuler': 'Cancel', 'Compte et données supprimés.': 'Account and data deleted.',
    'Export demandé : le fichier sera envoyé sur Telegram.': 'Export requested: the file will be sent on Telegram.',
    'Bientôt disponible.': 'Coming soon.',
    'État : activées': 'Status: enabled', 'État : désactivées': 'Status: disabled',
    'Les alertes sont liées à votre compte Telegram.': 'Alerts are linked to your Telegram account.',
    'Ouvrez cette page depuis Telegram pour gérer les alertes.': 'Open this page from Telegram to manage alerts.',
    'Activer': 'Enable', 'Désactiver': 'Disable', 'Alertes activées.': 'Alerts enabled.', 'Alertes désactivées.': 'Alerts disabled.',
    'Authentification Telegram requise.': 'Telegram authentication required.',
    'Probabilité Betfair sans marge moins prix Polymarket, en points.': 'Betfair probability without margin minus Polymarket price, in points.',
    'Écart moins le spread Polymarket (coût d’achat et de vente).': 'Gap minus the Polymarket spread (buy and sell cost).',
    'Fort ≥ 4 pts nets, Moyen ≥ 2, Faible < 2. Limité si la liquidité Polymarket est sous 5 000 $. Ce n’est pas une probabilité de gain.':
      'High ≥ 4 net pts, Medium ≥ 2, Low < 2. Limited if Polymarket liquidity is under $5,000. This is not a probability of winning.',
    'Qualité des probabilités : jauge pleine = Brier faible. Le score exact figure dans les fiches.':
      'Quality of probabilities: full gauge = low Brier. The exact score is shown in the details.',
    'Simulation à mise fixe de 1 unité sur des résultats passés. Très instable sur petit échantillon, aucun gain garanti.':
      'Fixed-stake simulation of 1 unit on past results. Very unstable on small samples, no guaranteed winnings.',
    'Mesure de précision d’une probabilité. Plus bas = plus précis.': 'Measure of probability accuracy. Lower = more accurate.',
    'Combinaison des favoris de 4 blocs : résultat, BTTS, mi-temps, profil de buts.': 'Combination of the favourites of 4 blocks: result, BTTS, half-time, goals profile.',
    'Match en cours avec sa minute de jeu / match terminé.': 'Match in progress with its minute / finished match.',
    'ESPN en priorité, à défaut la source de données de l’Observatoire.': 'ESPN first, otherwise the Observatoire data source.',
    'Issue du signal après le score final. Les remboursés sont exclus du calcul.': 'Signal outcome after the final score. Refunds are excluded from the calculation.',
    'Auj.': 'Today', 'Dem.': 'Tomorrow', 'Hier': 'Yesterday',
  },
  ru: {
    'Truevalue — Analyse statistique': 'Truevalue — Статистический анализ',
    'Analyse statistique : Truevalue compare Betfair et Polymarket et suit les résultats. Réservé aux majeurs (18+), à but informatif, sans gain garanti.':
      'Статистический анализ: Truevalue сравнивает Betfair и Polymarket и отслеживает результаты. Только для совершеннолетних (18+), информационно, без гарантии выигрыша.',
    'Outil d’analyse statistique · 18+ · aucun gain garanti · non affilié à Betfair ni Polymarket.':
      'Инструмент статистического анализа · 18+ · выигрыш не гарантирован · не связан с Betfair или Polymarket.',
    'Chargement…': 'Загрузка…', 'Réessayer': 'Повторить', 'Aucun résultat pour ce filtre.': 'Нет результатов по этому фильтру.',
    'Données indisponibles.': 'Данные недоступны.', 'Aucune donnée disponible pour le moment.': 'Пока нет данных.',
    'Voir les {n} autres': 'Показать ещё {n}', 'Afficher les {n} autres': 'Показать ещё {n}',
    'Suivre': 'Следить', 'Suivi ▾': 'Вы подписаны ▾', 'Suivre ce match': 'Следить за матчем',
    'Fort': 'Высокий', 'Moyen': 'Средний', 'Faible': 'Низкий', 'Betfair seul': 'Только Betfair',
    'Confirmé': 'Подтверждён', 'Infirmé': 'Опровергнут', 'Remboursé': 'Возврат',
    'Haute': 'Высокая', 'Moyenne': 'Средняя', 'Brier': 'Бриер', 'Précision': 'Точность', 'ROI simulé': 'Симуляция ROI',
    'ROI simulé : mise fixe de 1 unité par signal, sur des résultats passés. Très instable sur petit échantillon. Ce n’est pas un gain garanti.':
      'Симуляция ROI: фиксированная ставка 1 единица на сигнал по прошедшим результатам. Очень нестабильно на малой выборке. Это не гарантия выигрыша.',
    'échantillon trop faible': 'слишком малая выборка',
    'Scores : ESPN, à défaut la source de données de l’Observatoire.': 'Счёт: ESPN, иначе источник данных Observatoire.',
    'Source en panne : {n}. Les chiffres peuvent être incomplets.': 'Источник недоступен: {n}. Данные могут быть неполными.',
    'Source en retard : {n}.': 'Источник с задержкой: {n}.', 'fraîcheur inconnue': 'свежесть неизвестна',
    'Résultat': 'Результат', 'BTTS': 'BTTS', 'Mi-temps': 'Тайм', 'Buts': 'Голы', 'Buts 1,5': 'Голы 1,5', 'Buts 2,5': 'Голы 2,5', 'Buts 3,5': 'Голы 3,5', 'Marché': 'Рынок',
    'Écarts': 'Разрывы', 'Observatoire': 'Observatoire', 'Profil': 'Профиль', 'Bilan': 'Итоги', 'Résultats': 'Результаты',
    'À propos': 'О проекте', 'Contact': 'Контакты', 'Confidentialité': 'Конфиденциальность', 'CGU': 'Условия',
    'Glossaire': 'Глоссарий', 'Actualiser': 'Обновить', 'Mes suivis': 'Мои подписки', 'Alertes': 'Оповещения',
    'Écarts · {n}': 'Разрывы · {n}', 'Tous': 'Все',
    'Prioritaires': 'Приоритетные', 'Plusieurs marchés + Polymarket': 'Несколько рынков + Polymarket',
    'Plusieurs marchés': 'Несколько рынков', 'Sans Polymarket': 'Без Polymarket',
    'Autres разрывы': 'Другие разрывы', 'Autres écarts': 'Другие разрывы', 'Un seul marché': 'Один рынок',
    'Aucun écart pour ce filtre.': 'Нет разрывов по этому фильтру.', 'Carte des écarts': 'Карта разрывов',
    'Moyenne ': 'Среднее ', 'La taille montre la liquidité, la couleur la valeur nette.': 'Размер показывает ликвидность, цвет — чистую ценность.',
    '{n} marchés': '{n} рынков', 'Marchés': 'Рынки', 'Betfair': 'Betfair', 'Polymarket': 'Polymarket',
    'spread': 'спред', 'pas de correspondance Polymarket': 'нет соответствия Polymarket',
    'Liquidité': 'Ликвидность', 'limitée': 'ограниченная', 'En direct': 'В прямом эфире', 'Source du score': 'Источник счёта',
    'Prioritaire': 'Приоритетный', 'Aucun marché disponible.': 'Нет доступных рынков.',
    '7 jours': '7 дней', '30 jours': '30 дней', 'Répartition': 'Распределение', ' confirmés': ' подтверждено',
    'Qui était le plus juste ?': 'Кто был точнее?', 'Mise par signal': 'Ставка на сигнал',
    'Signaux évalués': 'Оценено сигналов', 'Signaux clôturés': 'Закрытые сигналы',
    'Aucun signal clôturé sur cette période.': 'За этот период нет закрытых сигналов.',
    'Les statistiques globales couvrent tous les signaux ; la liste est filtrée par période.':
      'Общая статистика охватывает все сигналы; список отфильтрован по периоду.',
    'Trier :': 'Сортировка:', 'Date': 'Дата', 'Ligue': 'Лига', 'Signal': 'Сигнал',
    'Direct · {n}': 'В эфире · {n}', '♥ Suivis': '♥ Избранное', '● En direct': '● В эфире', 'FT': 'FT', 'En jeu': 'В игре',
    'Aucun résultat pour vos matchs suivis. Suivez un match depuis l’onglet Écarts.':
      'Нет результатов для отслеживаемых матчей. Следите за матчем во вкладке «Разрывы».',
    'Score final': 'Финальный счёт', 'Résultat du signal': 'Результат信号',
    'Résultat du signal non disponible pour cette source.': 'Результат сигнала недоступен для этого источника.',
    'Meilleure configuration': 'Лучшая конфигурация', 'Configurations': 'Конфигурации', 'Marchés': 'Рынки', 'Ligues': 'Лиги',
    'Taux': 'Процент', 'ROI': 'ROI', 'Volume': 'Объём', ' signaux · Précision ': ' сигналов · Точность ',
    'Aucune configuration disponible.': 'Нет доступных конфигураций.', 'Aucune ligue disponible.': 'Нет доступных лиг.',
    'Précision : plus la jauge est pleine, plus les probabilités étaient justes (Brier dans le détail). ROI : simulation à mise fixe sur le passé, instable sur petit échantillon.':
      'Точность: чем полнее шкала, тем точнее были вероятности (Бриер в деталях). ROI: симуляция с фиксированной ставкой на прошлых данных, нестабильна на малой выборке.',
    'ROI affiché à partir de 10 signaux cotés.': 'ROI отображается начиная с 10 сигналов с котировками.',
    'Plus de 1,5 buts': 'Больше 1,5 голов',
    'Plus de 2,5 buts': 'Больше 2,5 голов',
    'Plus de 3,5 buts': 'Больше 3,5 голов',
    'Moins de 1,5 buts': 'Меньше 1,5 голов',
    'Moins de 2,5 buts': 'Меньше 2,5 голов',
    'Moins de 3,5 buts': 'Меньше 3,5 голов',
    'Moins de 1,5 · Moins de 2,5 · Moins de 3,5 buts': 'Меньше 1,5 · Меньше 2,5 · Меньше 3,5 голов',
    'Plus de 1,5 · Moins de 2,5 · Moins de 3,5 buts': 'Больше 1,5 · Меньше 2,5 · Меньше 3,5 голов',
    'Plus de 1,5 · Plus de 2,5 · Moins de 3,5 buts': 'Больше 1,5 · Больше 2,5 · Меньше 3,5 голов',
    'Plus de 1,5 · Plus de 2,5 · Plus de 3,5 buts': 'Больше 1,5 · Больше 2,5 · Больше 3,5 голов',
    'Profil de buts': 'Профиль голов',
    'Matchs de cette ligue': 'Матчи этой лиги',
    'Pas encore de match joué dans cette ligue.': 'В этой лиге ещё нет сыгранных матчей.',
    'Toutes les dates': 'Все даты',
    'À venir': 'Предстоящие', 'Joués': 'Сыгранные',
    'Toutes': 'Все',
    'vérifié': 'проверено',
    'Matchs · {n}': 'Матчи · {n}',
    'MT': 'Тайм',
    'marchés': 'рынков',
    'À défaut de cote de clôture, le calcul utilise la cote enregistrée lors de la collecte du match.': 'Если нет коэффициента закрытия, расчёт использует коэффициент, сохранённый при сборе данных матча.',
    'ROI indisponible : aucune cote disponible.': 'ROI недоступен: нет коэффициента.',
    'Configuration': 'Конфигурация', 'Ligue': 'Лига', 'Performance par marché': 'Эффективность по рынкам',
    'Échantillon faible : à interpréter avec prudence.': 'Малая выборка: интерпретируйте осторожно.',
    'Aucune donnée par marché.': 'Нет данных по рынкам.', 'Performance par ligue': 'Эффективность по лигам',
    ' matchs joués · Précision ': ' матчей сыграно · Точность ', 'échantillon faible': 'малая выборка',
    'Touchez une ligue pour voir ses matchs.': 'Нажмите на лигу, чтобы увидеть её матчи.',
    'Aucune ligue pour cette configuration.': 'Нет лиг для этой конфигурации.',
    'À venir · {n}': 'Предстоящие · {n}', 'Joués · {n}': 'Сыгранные · {n}', 'Aucun match pour ce filtre.': 'Нет матчей по этому фильтру.',
    ' matchs joués': ' матчей сыграно', 'Configuration introuvable': 'Конфигурация не найдена',
    'Ligue introuvable': 'Лига не найдена', 'Marché introuvable': 'Рынок не найден',
    'Meilleures configurations dans cette ligue': 'Лучшие конфигурации в этой лиге',
    'Pas encore assez de matchs dans cette ligue.': 'Пока недостаточно матчей в этой лиге.',
    'Configurations classées sur ce marché': 'Конфигурации по этому рынку',
    'Aucune configuration pour ce marché.': 'Нет конфигураций для этого рынка.',
    'Suivez une configuration, un marché, une ligue ou une combinaison (par exemple le marché Buts en Ligue 1). Leurs prochains matchs apparaissent ici.':
      'Следите за конфигурацией, рынком, лигой или комбинацией (например, рынок голов в Лиге 1). Их предстоящие матчи появятся здесь.',
    'Pour commencer': 'Начните здесь', 'Marché Buts': 'Рынок голов', 'Buts · Ligue 1': 'Голы · Лига 1',
    'Astuce : le bouton Suivre est en haut de chaque fiche (configuration, marché, ligue).':
      'Подсказка: кнопка «Следить» вверху каждой карточки (конфигурация, рынок, лига).',
    'Prochains matchs': 'Предстоящие матчи', 'Suivis · {n}': 'Подписки · {n}',
    'Aucun match à venir pour vos suivis.': 'Нет предстоящих матчей по вашим подпискам.',
    'Touchez la cloche pour régler les notifications d’un suivi.': 'Нажмите колокольчик, чтобы настроить уведомления подписки.',
    'Marché d’une configuration': 'Рынок конфигурации', 'Configuration dans une ligue': 'Конфигурация в лиге',
    'Marché d’une ligue': 'Рынок лиги', ' joués · ': ' сыграно · ', ' à venir': ' впереди',
    'Choisissez ce que vous voulez suivre': 'Выберите, за чем следить',
    'Notifications': 'Уведомления', 'Perso': 'Свои', 'Aucune': 'Нет',
    ' matchs à venir concernés': ' предстоящих матчей', ' match à venir concerné': ' предстоящий матч',
    'Choisissez au moins un critère.': 'Выберите хотя бы один критерий.',
    'Nouveau match à venir': 'Новый предстоящий матч', 'Résultat du match': 'Результат матча', 'Rappel 1 h avant': 'Напоминание за 1 ч',
    'Niveau :': 'Уровень:', 'Moyen +': 'Средний +',
    'Langue détectée : {n} · Telegram ou navigateur': 'Обнаруженный язык: {n} · Telegram или браузер',
    'Toutes les alertes de ce suivi (10 par jour maximum, tous suivis confondus).':
      'Все оповещения этой подписки (максимум 10 в день на все подписки).',
    'Le suivi reste dans Mes suivis, sans alerte.': 'Подписка остаётся в «Моих подписках», без оповещений.',
    'Modifier le suivi': 'Изменить подписку', 'Enregistrer': 'Сохранить', 'Ne plus suivre': 'Отписаться',
    'Vous ne suivez plus ceci.': 'Вы больше не следите за этим.',
    'Suivez un match pour choisir ses marchés et être prévenu quand son écart évolue ou avant le coup d’envoi.':
      'Следите за матчем, чтобы выбрать рынки и получать уведомления об изменении разрыва или перед началом.',
    'Suggestions': 'Подсказки', 'Marchés suivis': 'Отслеживаемые рынки',
    'Betfair seul': 'Только Betfair', 'Écart, nouveaux marchés et résultat. 10 alertes par jour maximum.':
      'Разрыв, новые рынки и результат. Максимум 10 оповещений в день.',
    'Le match reste dans vos matchs suivis, sans alerte.': 'Матч остаётся в отслеживаемых, без оповещений.',
    'Valeur nette au-dessus du seuil': 'Чистая ценность выше порога',
    'Nouveau marché disponible': 'Новый рынок доступен', 'Correspondance Polymarket trouvée': 'Найдено соответствие Polymarket',
    'Rappel 1 h avant le match': 'Напоминание за 1 ч до матча', 'Seuil :': 'Порог:', ' pts': ' п.',
    'Suivi ajouté.': 'Подписка добавлена.', 'Suivi mis à jour.': 'Подписка обновлена.', 'Match suivi.': 'Матч добавлен в отслеживаемые.',
    'Vous ne suivez plus ce match.': 'Вы больше не следите за этим матчем.', 'Données actualisées.': 'Данные обновлены.',
    'Préférences': 'Настройки', 'Langue': 'Язык', 'Fuseau horaire': 'Часовой пояс', 'Détecté automatiquement': 'Определяется автоматически',
    'Auto': 'Авто', 'Clair': 'Светлая', 'Sombre': 'Тёмная', 'Français': 'Французский', 'Russe': 'Русский', 'Espagnol': 'Испанский',
    'Alertes Telegram': 'Оповещения Telegram', 'Heures calmes': 'Тихие часы', '22 h – 8 h': '22:00 – 08:00',
    'Plafond par jour :': 'Лимит в день:', 'Matchs suivis': 'Отслеживаемые матчи',
    'Suivis de l’Observatoire': 'Подписки Observatoire', 'Informations légales': 'Юридическая информация', "Conditions générales d’utilisation": 'Условия использования',
    'Politique de confidentialité': 'Политика конфиденциальности', 'Mentions légales': 'Правовая информация', 'Jeu responsable': 'Ответственная игра',
    'Aide': 'Помощь', 'Contacter le support': 'Связаться с поддержкой', 'Mes données': 'Мои данные', 'Exporter mes données': 'Экспорт данных',
    'Supprimer mes données': 'Удалить мои данные', 'Utilisateur Telegram': 'Пользователь Telegram', 'Mode navigateur': 'Режим браузера',
    'Compte lié à Telegram': 'Аккаунт привязан к Telegram', 'Ouvrez l’app depuis Telegram pour lier votre compte': 'Откройте приложение из Telegram, чтобы привязать аккаунт',
    'Texte provisoire, à remplacer par le texte juridique validé.': 'Временный текст, заменить на утверждённый юридический текст.',
    'Supprimer mes données ?': 'Удалить мои данные?',
    'Vos suivis, réglages et alertes seront supprimés de cet appareil. Cette action est irréversible.':
      'Ваши подписки, настройки и оповещения будут удалены с этого устройства. Это действие необратимо.',
    'Supprimer définitivement': 'Удалить навсегда', 'Annuler': 'Отмена', 'Compte et données supprimés.': 'Аккаунт и данные удалены.',
    'Export demandé : le fichier sera envoyé sur Telegram.': 'Запрошен экспорт: файл будет отправлен в Telegram.',
    'Bientôt disponible.': 'Скоро будет доступно.',
    'État : activées': 'Статус: включены', 'État : désactivées': 'Статус: выключены',
    'Les alertes sont liées à votre compte Telegram.': 'Оповещения привязаны к вашему аккаунту Telegram.',
    'Ouvrez cette page depuis Telegram pour gérer les alertes.': 'Откройте страницу из Telegram, чтобы управлять оповещениями.',
    'Activer': 'Включить', 'Désactiver': 'Выключить', 'Alertes activées.': 'Оповещения включены.', 'Alertes désactivées.': 'Оповещения выключены.',
    'Authentification Telegram requise.': 'Требуется авторизация Telegram.',
    'Probabilité Betfair sans marge moins prix Polymarket, en points.': 'Вероятность Betfair без маржи минус цена Polymarket, в пунктах.',
    'Écart moins le spread Polymarket (coût d’achat et de vente).': 'Разрыв минус спред Polymarket (стоимость покупки и продажи).',
    'Fort ≥ 4 pts nets, Moyen ≥ 2, Faible < 2. Limité si la liquidité Polymarket est sous 5 000 $. Ce n’est pas une probabilité de gain.':
      'Высокий ≥ 4 чистых п., Средний ≥ 2, Низкий < 2. Ограниченный, если ликвидность Polymarket ниже 5 000 $. Это не вероятность выигрыша.',
    'Qualité des probabilités : jauge pleine = Brier faible. Le score exact figure dans les fiches.':
      'Качество вероятностей: полная шкала = низкий Бриер. Точный показатель в карточках.',
    'Simulation à mise fixe de 1 unité sur des résultats passés. Très instable sur petit échantillon, aucun gain garanti.':
      'Симуляция с фиксированной ставкой 1 единица на прошлых результатах. Нестабильно на малой выборке, выигрыш не гарантирован.',
    'Mesure de précision d’une probabilité. Plus bas = plus précis.': 'Мера точности вероятности. Ниже = точнее.',
    'Combinaison des favoris de 4 blocs : résultat, BTTS, mi-temps, profil de buts.': 'Комбинация фаворитов 4 блоков: результат, BTTS, тайм, профиль голов.',
    'Match en cours avec sa minute de jeu / match terminé.': 'Матч в процессе с минутой / завершённый матч.',
    'ESPN en priorité, à défaut la source de données de l’Observatoire.': 'Сначала ESPN, иначе источник данных Observatoire.',
    'Issue du signal après le score final. Les remboursés sont exclus du calcul.': 'Исход сигнала после финального счёта. Возвраты исключены из расчёта.',
    'Auj.': 'Сегодня', 'Dem.': 'Завтра', 'Hier': 'Вчера',
  },
  es: {
    'Truevalue — Analyse statistique': 'Truevalue — Análisis estadístico',
    'Analyse statistique : Truevalue compare Betfair et Polymarket et suit les résultats. Réservé aux majeurs (18+), à but informatif, sans gain garanti.':
      'Análisis estadístico: Truevalue compara Betfair y Polymarket y sigue los resultados. Solo para mayores de 18 años, informativo, sin garantía de ganancias.',
    'Outil d’analyse statistique · 18+ · aucun gain garanti · non affilié à Betfair ni Polymarket.':
      'Herramienta de análisis estadístico · 18+ · sin garantía de ganancias · no afiliado a Betfair ni Polymarket.',
    'Chargement…': 'Cargando…', 'Réessayer': 'Reintentar', 'Aucun résultat pour ce filtre.': 'No hay resultados para este filtro.',
    'Données indisponibles.': 'Datos no disponibles.', 'Aucune donnée disponible pour le moment.': 'Todavía no hay datos.',
    'Voir les {n} autres': 'Ver {n} más', 'Afficher les {n} autres': 'Mostrar {n} más',
    'Suivre': 'Seguir', 'Suivi ▾': 'Siguiendo ▾', 'Suivre ce match': 'Seguir este partido',
    'Fort': 'Alto', 'Moyen': 'Medio', 'Faible': 'Bajo', 'Betfair seul': 'Solo Betfair',
    'Confirmé': 'Confirmado', 'Infirmé': 'Refutado', 'Remboursé': 'Reembolsado',
    'Haute': 'Alta', 'Moyenne': 'Media', 'Brier': 'Brier', 'Précision': 'Precisión', 'ROI simulé': 'ROI simulado',
    'ROI simulé : mise fixe de 1 unité par signal, sur des résultats passés. Très instable sur petit échantillon. Ce n’est pas un gain garanti.':
      'ROI simulado: apuesta fija de 1 unidad por señal sobre resultados pasados. Muy inestable con muestras pequeñas. No es una ganancia garantizada.',
    'échantillon trop faible': 'muestra demasiado pequeña',
    'Scores : ESPN, à défaut la source de données de l’Observatoire.': 'Marcadores: ESPN o, en su defecto, la fuente de datos de Observatoire.',
    'Source en panne : {n}. Les chiffres peuvent être incomplets.': 'Fuente caída: {n}. Las cifras pueden estar incompletas.',
    'Source en retard : {n}.': 'Fuente retrasada: {n}.', 'fraîcheur inconnue': 'frescura desconocida',
    'Résultat': 'Resultado', 'BTTS': 'BTTS', 'Mi-temps': 'Descanso', 'Buts': 'Goles', 'Buts 1,5': 'Goles 1,5', 'Buts 2,5': 'Goles 2,5', 'Buts 3,5': 'Goles 3,5', 'Marché': 'Mercado',
    'Écarts': 'Diferencias', 'Observatoire': 'Observatoire', 'Profil': 'Perfil', 'Bilan': 'Balance', 'Résultats': 'Resultados',
    'À propos': 'Acerca de', 'Contact': 'Contacto', 'Confidentialité': 'Privacidad', 'CGU': 'Términos',
    'Glossaire': 'Glosario', 'Actualiser': 'Actualizar', 'Mes suivis': 'Mis seguimientos', 'Alertes': 'Alertas',
    'Écarts · {n}': 'Diferencias · {n}', 'Tous': 'Todos',
    'Prioritaires': 'Prioritarios', 'Plusieurs marchés + Polymarket': 'Varios mercados + Polymarket',
    'Plusieurs marchés': 'Varios mercados', 'Sans Polymarket': 'Sin Polymarket',
    'Autres écarts': 'Otras diferencias', 'Un seul marché': 'Un solo mercado',
    'Aucun écart pour ce filtre.': 'No hay diferencias para este filtro.', 'Carte des écarts': 'Mapa de diferencias',
    'Moyenne ': 'Media ', 'La taille montre la liquidité, la couleur la valeur nette.': 'El tamaño muestra la liquidez, el color el valor neto.',
    '{n} marchés': '{n} mercados', 'Marchés': 'Mercados', 'Betfair': 'Betfair', 'Polymarket': 'Polymarket',
    'spread': 'spread', 'pas de correspondance Polymarket': 'sin correspondencia en Polymarket',
    'Liquidité': 'Liquidez', 'limitée': 'limitada', 'En direct': 'En directo', 'Source du score': 'Fuente del marcador',
    'Prioritaire': 'Prioritario', 'Aucun marché disponible.': 'No hay mercados disponibles.',
    '7 jours': '7 días', '30 jours': '30 días', 'Répartition': 'Distribución', ' confirmés': ' confirmados',
    'Qui était le plus juste ?': '¿Quién fue más preciso?', 'Mise par signal': 'Apuesta por señal',
    'Signaux évalués': 'Señales evaluadas', 'Signaux clôturés': 'Señales cerradas',
    'Aucun signal clôturé sur cette période.': 'No hay señales cerradas en este período.',
    'Les statistiques globales couvrent tous les signaux ; la liste est filtrée par période.':
      'Las estadísticas generales cubren todas las señales; la lista está filtrada por período.',
    'Trier :': 'Ordenar:', 'Date': 'Fecha', 'Ligue': 'Liga', 'Signal': 'Señal',
    'Direct · {n}': 'Directo · {n}', '♥ Suivis': '♥ Seguidos', '● En direct': '● En directo', 'FT': 'FT', 'En jeu': 'En juego',
    'Aucun résultat pour vos matchs suivis. Suivez un match depuis l’onglet Écarts.':
      'No hay resultados para tus partidos seguidos. Sigue un partido desde la pestaña Diferencias.',
    'Score final': 'Marcador final', 'Résultat du signal': 'Resultado de la señal',
    'Résultat du signal non disponible pour cette source.': 'Resultado de la señal no disponible para esta fuente.',
    'Meilleure configuration': 'Mejor configuración', 'Configurations': 'Configuraciones', 'Marchés': 'Mercados', 'Ligues': 'Ligas',
    'Taux': 'Tasa', 'ROI': 'ROI', 'Volume': 'Volumen', ' signaux · Précision ': ' señales · Precisión ',
    'Aucune configuration disponible.': 'No hay configuraciones disponibles.', 'Aucune ligue disponible.': 'No hay ligas disponibles.',
    'Précision : plus la jauge est pleine, plus les probabilités étaient justes (Brier dans le détail). ROI : simulation à mise fixe sur le passé, instable sur petit échantillon.':
      'Precisión: cuanto más llena la barra, más acertadas eran las probabilidades (Brier en el detalle). ROI: simulación con apuesta fija sobre el pasado, inestable con muestras pequeñas.',
    'ROI affiché à partir de 10 signaux cotés.': 'ROI mostrado a partir de 10 señales con cuota.',
    'Plus de 1,5 buts': 'Más de 1,5 goles',
    'Plus de 2,5 buts': 'Más de 2,5 goles',
    'Plus de 3,5 buts': 'Más de 3,5 goles',
    'Moins de 1,5 buts': 'Menos de 1,5 goles',
    'Moins de 2,5 buts': 'Menos de 2,5 goles',
    'Moins de 3,5 buts': 'Menos de 3,5 goles',
    'Moins de 1,5 · Moins de 2,5 · Moins de 3,5 buts': 'Menos de 1,5 · Menos de 2,5 · Menos de 3,5 goles',
    'Plus de 1,5 · Moins de 2,5 · Moins de 3,5 buts': 'Más de 1,5 · Menos de 2,5 · Menos de 3,5 goles',
    'Plus de 1,5 · Plus de 2,5 · Moins de 3,5 buts': 'Más de 1,5 · Más de 2,5 · Menos de 3,5 goles',
    'Plus de 1,5 · Plus de 2,5 · Plus de 3,5 buts': 'Más de 1,5 · Más de 2,5 · Más de 3,5 goles',
    'Profil de buts': 'Perfil de goles',
    'Matchs de cette ligue': 'Partidos de esta liga',
    'Pas encore de match joué dans cette ligue.': 'Todavía no hay partidos jugados en esta liga.',
    'Toutes les dates': 'Todas las fechas',
    'À venir': 'Próximos', 'Joués': 'Jugados',
    'Toutes': 'Todas',
    'vérifié': 'verificado',
    'Matchs · {n}': 'Partidos · {n}',
    'MT': 'HT',
    'marchés': 'mercados',
    'À défaut de cote de clôture, le calcul utilise la cote enregistrée lors de la collecte du match.': 'Si no hay cuota de cierre, el cálculo usa la cuota guardada cuando se recogió el partido.',
    'ROI indisponible : aucune cote disponible.': 'ROI no disponible: no hay cuota.',
    'Configuration': 'Configuración', 'Ligue': 'Liga', 'Performance par marché': 'Rendimiento por mercado',
    'Échantillon faible : à interpréter avec prudence.': 'Muestra pequeña: interpretar con cautela.',
    'Aucune donnée par marché.': 'No hay datos por mercado.', 'Performance par ligue': 'Rendimiento por liga',
    ' matchs joués · Précision ': ' partidos jugados · Precisión ', 'échantillon faible': 'muestra pequeña',
    'Touchez une ligue pour voir ses matchs.': 'Toca una liga para ver sus partidos.',
    'Aucune ligue pour cette configuration.': 'No hay ligas para esta configuración.',
    'À venir · {n}': 'Próximos · {n}', 'Joués · {n}': 'Jugados · {n}', 'Aucun match pour ce filtre.': 'No hay partidos para este filtro.',
    ' matchs joués': ' partidos jugados', 'Configuration introuvable': 'Configuración no encontrada',
    'Ligue introuvable': 'Liga no encontrada', 'Marché introuvable': 'Mercado no encontrado',
    'Meilleures configurations dans cette ligue': 'Mejores configuraciones en esta liga',
    'Pas encore assez de matchs dans cette ligue.': 'Todavía no hay suficientes partidos en esta liga.',
    'Configurations classées sur ce marché': 'Configuraciones clasificadas en este mercado',
    'Aucune configuration pour ce marché.': 'No hay configuraciones para este mercado.',
    'Suivez une configuration, un marché, une ligue ou une combinaison (par exemple le marché Buts en Ligue 1). Leurs prochains matchs apparaissent ici.':
      'Sigue una configuración, mercado, liga o combinación (por ejemplo, el mercado de goles de Ligue 1). Sus próximos partidos aparecen aquí.',
    'Pour commencer': 'Para empezar', 'Marché Buts': 'Mercado de goles', 'Buts · Ligue 1': 'Goles · Ligue 1',
    'Astuce : le bouton Suivre est en haut de chaque fiche (configuration, marché, ligue).':
      'Consejo: el botón Seguir está arriba de cada ficha (configuración, mercado, liga).',
    'Prochains matchs': 'Próximos partidos', 'Suivis · {n}': 'Seguimientos · {n}',
    'Aucun match à venir pour vos suivis.': 'No hay partidos próximos para tus seguimientos.',
    'Touchez la cloche pour régler les notifications d’un suivi.': 'Toca la campana para ajustar las notificaciones de un seguimiento.',
    'Marché d’une configuration': 'Mercado de una configuración', 'Configuration dans une ligue': 'Configuración en una liga',
    'Marché d’une ligue': 'Mercado de una liga', ' joués · ': ' jugados · ', ' à venir': ' próximos',
    'Choisissez ce que vous voulez suivre': 'Elige qué quieres seguir',
    'Notifications': 'Notificaciones', 'Perso': 'Personalizadas', 'Aucune': 'Ninguna',
    ' matchs à venir concernés': ' partidos próximos afectados', ' match à venir concerné': ' partido próximo afectado',
    'Choisissez au moins un critère.': 'Elige al menos un criterio.',
    'Nouveau match à venir': 'Nuevo partido próximo', 'Résultat du match': 'Resultado del partido', 'Rappel 1 h avant': 'Recordatorio 1 h antes',
    'Niveau :': 'Nivel:', 'Moyen +': 'Medio +',
    'Langue détectée : {n} · Telegram ou navigateur': 'Idioma detectado: {n} · Telegram o navegador',
    'Toutes les alertes de ce suivi (10 par jour maximum, tous suivis confondus).':
      'Todas las alertas de este seguimiento (10 al día como máximo, entre todos los seguimientos).',
    'Le suivi reste dans Mes suivis, sans alerte.': 'El seguimiento permanece en Mis seguimientos, sin alerta.',
    'Modifier le suivi': 'Editar seguimiento', 'Enregistrer': 'Guardar', 'Ne plus suivre': 'Dejar de seguir',
    'Vous ne suivez plus ceci.': 'Ya no sigues esto.',
    'Suivez un match pour choisir ses marchés et être prévenu quand son écart évolue ou avant le coup d’envoi.':
      'Sigue un partido para elegir sus mercados y recibir avisos cuando cambie la diferencia o antes del inicio.',
    'Suggestions': 'Sugerencias', 'Marchés suivis': 'Mercados seguidos',
    'Betfair seul': 'Solo Betfair', 'Écart, nouveaux marchés et résultat. 10 alertes par jour maximum.':
      'Diferencia, nuevos mercados y resultado. Máximo 10 alertas al día.',
    'Le match reste dans vos matchs suivis, sans alerte.': 'El partido permanece en tus partidos seguidos, sin alerta.',
    'Valeur nette au-dessus du seuil': 'Valor neto por encima del umbral',
    'Nouveau marché disponible': 'Nuevo mercado disponible', 'Correspondance Polymarket trouvée': 'Coincidencia con Polymarket encontrada',
    'Rappel 1 h avant le match': 'Recordatorio 1 h antes del partido', 'Seuil :': 'Umbral:', ' pts': ' pts',
    'Suivi ajouté.': 'Seguimiento añadido.', 'Suivi mis à jour.': 'Seguimiento actualizado.', 'Match suivi.': 'Partido seguido.',
    'Vous ne suivez plus ce match.': 'Ya no sigues este partido.', 'Données actualisées.': 'Datos actualizados.',
    'Préférences': 'Preferencias', 'Langue': 'Idioma', 'Fuseau horaire': 'Zona horaria', 'Détecté automatiquement': 'Detectada automáticamente',
    'Auto': 'Auto', 'Clair': 'Claro', 'Sombre': 'Oscuro', 'Français': 'Francés', 'Russe': 'Ruso', 'Espagnol': 'Español',
    'Alertes Telegram': 'Alertas de Telegram', 'Heures calmes': 'Horas tranquilas', '22 h – 8 h': '22 h – 8 h',
    'Plafond par jour :': 'Límite diario:', 'Matchs suivis': 'Partidos seguidos',
    'Suivis de l’Observatoire': 'Seguimientos de Observatoire', 'Informations légales': 'Información legal', "Conditions générales d’utilisation": 'Términos de uso',
    'Politique de confidentialité': 'Política de privacidad', 'Mentions légales': 'Aviso legal', 'Jeu responsable': 'Juego responsable',
    'Aide': 'Ayuda', 'Contacter le support': 'Contactar con soporte', 'Mes données': 'Mis datos', 'Exporter mes données': 'Exportar mis datos',
    'Supprimer mes données': 'Eliminar mis datos', 'Utilisateur Telegram': 'Usuario de Telegram', 'Mode navigateur': 'Modo navegador',
    'Compte lié à Telegram': 'Cuenta vinculada a Telegram', 'Ouvrez l’app depuis Telegram pour lier votre compte': 'Abre la app desde Telegram para vincular tu cuenta',
    'Texte provisoire, à remplacer par le texte juridique validé.': 'Texto provisional, a sustituir por el texto jurídico aprobado.',
    'Supprimer mes données ?': '¿Eliminar mis datos?',
    'Vos suivis, réglages et alertes seront supprimés de cet appareil. Cette action est irréversible.':
      'Tus seguimientos, ajustes y alertas se eliminarán de este dispositivo. Esta acción es irreversible.',
    'Supprimer définitivement': 'Eliminar definitivamente', 'Annuler': 'Cancelar', 'Compte et données supprimés.': 'Cuenta y datos eliminados.',
    'Export demandé : le fichier sera envoyé sur Telegram.': 'Exportación solicitada: el archivo se enviará por Telegram.',
    'Bientôt disponible.': 'Próximamente.',
    'État : activées': 'Estado: activadas', 'État : désactivées': 'Estado: desactivadas',
    'Les alertes sont liées à votre compte Telegram.': 'Las alertas están vinculadas a tu cuenta de Telegram.',
    'Ouvrez cette page depuis Telegram pour gérer les alertes.': 'Abre esta página desde Telegram para gestionar las alertas.',
    'Activer': 'Activar', 'Désactiver': 'Desactivar', 'Alertes activées.': 'Alertas activadas.', 'Alertes désactivées.': 'Alertas desactivadas.',
    'Authentification Telegram requise.': 'Se requiere autenticación de Telegram.',
    'Probabilité Betfair sans marge moins prix Polymarket, en points.': 'Probabilidad Betfair sin margen menos precio de Polymarket, en puntos.',
    'Écart moins le spread Polymarket (coût d’achat et de vente).': 'Diferencia menos el spread de Polymarket (coste de compra y venta).',
    'Fort ≥ 4 pts nets, Moyen ≥ 2, Faible < 2. Limité si la liquidité Polymarket est sous 5 000 $. Ce n’est pas une probabilité de gain.':
      'Alto ≥ 4 puntos netos, Medio ≥ 2, Bajo < 2. Limitado si la liquidez de Polymarket es inferior a 5.000 $. No es una probabilidad de ganancia.',
    'Qualité des probabilités : jauge pleine = Brier faible. Le score exact figure dans les fiches.':
      'Calidad de las probabilidades: barra llena = Brier bajo. El valor exacto está en los detalles.',
    'Simulation à mise fixe de 1 unité sur des résultats passés. Très instable sur petit échantillon, aucun gain garanti.':
      'Simulación con apuesta fija de 1 unidad sobre resultados pasados. Muy inestable con muestras pequeñas, sin ganancia garantizada.',
    'Mesure de précision d’une probabilité. Plus bas = plus précis.': 'Medida de precisión de una probabilidad. Más bajo = más preciso.',
    'Combinaison des favoris de 4 blocs : résultat, BTTS, mi-temps, profil de buts.': 'Combinación de favoritos de 4 bloques: resultado, BTTS, descanso, perfil de goles.',
    'Match en cours avec sa minute de jeu / match terminé.': 'Partido en curso con su minuto / partido terminado.',
    'ESPN en priorité, à défaut la source de données de l’Observatoire.': 'ESPN primero o, en su defecto, la fuente de datos de Observatoire.',
    'Issue du signal après le score final. Les remboursés sont exclus du calcul.': 'Resultado de la señal tras el marcador final. Los reembolsos se excluyen del cálculo.',
    'Auj.': 'Hoy', 'Dem.': 'Mañana', 'Hier': 'Ayer',
  },
};
