// Internationalisation restaurée avec l'ancien design : l'anglais est la
// langue principale par défaut (détection Telegram puis navigateur).
// Les clés sont les libellés français d'origine ; une chaîne sans entrée
// reste en français (traduction progressive, comme l'ancien système).
// Les noms propres et les codes ne sont pas traduits.

import { state, savePrefs } from './state.js';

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

export function detectLang() {
  if (typeof window === 'undefined') return 'en';
  const tg = window.Telegram?.WebApp?.initDataUnsafe?.user?.language_code;
  const fromTelegram = supported(tg);
  if (fromTelegram) return fromTelegram;
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const code of langs) {
    const found = supported(code);
    if (found) return found;
  }
  return 'en';
}

export const currentLang = () => {
  const pref = state.prefs?.lang || 'auto';
  return pref === 'auto' ? detectLang() : supported(pref) || 'en';
};

export const locale = () => LOCALES[currentLang()] || 'en-GB';

export function setLang(lang) {
  state.prefs.lang = lang === 'auto' || supported(lang) ? lang : 'auto';
  savePrefs();
}

export function t(fr, vars) {
  const table = DICT[currentLang()] || {};
  let out = table[fr] ?? fr;
  if (vars) out = out.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Traduit le texte d'un fragment HTML sans toucher aux balises ni aux
// attributs : les vues restent écrites en français, l'affichage est traduit.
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

const DICT = {
  en: {
    'Observatoire des marchés': 'Market Observatory',
    'Observatoire': 'Observatory',
    'Explorer': 'Explorer',
    'Profil': 'Profile',
    'Configurations': 'Configurations',
    'Configs': 'Configs',
    'Config. 3 blocs': 'Config. 3 blocks',
    'Config. 2 blocs': 'Config. 2 blocks',
    'Par bloc': 'By block',
    'Marchés': 'Markets',
    'Marchés les plus fiables': 'Most reliable markets',
    'Ligues': 'Leagues',
    'Matchs': 'Matches',
    'Zone': 'Zone',
    'Meilleure configuration': 'Best configuration',
    'Motifs statistiquement solides': 'Statistically solid patterns',
    'Les plus confirmées jusqu’ici': 'Most confirmed so far',
    'Prochains matchs': 'Upcoming matches',
    'Derniers résultats': 'Latest results',
    'Meilleures configurations dans cette ligue': 'Best configurations in this league',
    'Meilleures configurations dans cette zone': 'Best configurations in this zone',
    'Matchs de cette ligue': 'Matches in this league',
    'Matchs de cette zone': 'Matches in this zone',
    'Lecture des marchés': 'Market reading',
    'Convergences': 'Convergences',
    'Neutres': 'Neutral',
    'Contradictions': 'Contradictions',
    'Profil de buts': 'Goals profile',
    'Cohérent': 'Coherent',
    'Incohérent': 'Incoherent',
    'Suivre': 'Follow',
    '✓ Suivi': '✓ Following',
    'Afficher plus': 'Show more',
    'Afficher les': 'Show the',
    'Chargement des matchs…': 'Loading matches…',
    'Chargement du match…': 'Loading match…',
    'Chargement des mouvements…': 'Loading movements…',
    'Comprendre les chiffres': 'Understanding the numbers',
    'Langue': 'Language',
    'Apparence': 'Appearance',
    'Alertes Telegram': 'Telegram alerts',
    'Activer les alertes': 'Enable alerts',
    'Désactiver les alertes': 'Disable alerts',
    'Actualiser le statut': 'Refresh status',
    'Charger le statut': 'Load status',
    'Statut des alertes non chargé.': 'Alert status not loaded.',
    'Activées': 'Enabled',
    'Désactivées': 'Disabled',
    'Plafond par jour': 'Daily cap',
    'Heures calmes (22 h – 8 h)': 'Quiet hours (10 pm – 8 am)',
    'Administration — collecte': 'Administration — collection',
    'Code administrateur': 'Administrator code',
    'Date à collecter': 'Collection date',
    'Se connecter': 'Log in',
    'Se déconnecter (admin)': 'Log out (admin)',
    'Lancer une collecte (un lot)': 'Run a collection (one batch)',
    'Tendance récente (30 j)': 'Recent trend (30 days)',
    'Fraîcheur des données': 'Data freshness',
    'Réglages': 'Settings',
    'Retour à l’accueil': 'Back to home',
    '← Observatoire': '← Observatory',
    'Tout explorer →': 'Explore all →',
    'Suivi ajouté.': 'Follow added.',
    'Suivi retiré.': 'Follow removed.',
    'Alertes activées.': 'Alerts enabled.',
    'Alertes désactivées.': 'Alerts disabled.',
    'Outil d’analyse statistique · Réservé aux 18+ · Aucun gain garanti · Informations indicatives, pas un conseil en paris.': 'Statistical analysis tool · 18+ only · No guaranteed gains · Indicative information, not betting advice.',
  },
  es: {
    'Observatoire des marchés': 'Observatorio de mercados',
    'Observatoire': 'Observatorio',
    'Explorer': 'Explorar',
    'Profil': 'Perfil',
    'Configurations': 'Configuraciones',
    'Configs': 'Config.',
    'Config. 3 blocs': 'Config. 3 bloques',
    'Config. 2 blocs': 'Config. 2 bloques',
    'Par bloc': 'Por bloque',
    'Marchés': 'Mercados',
    'Marchés les plus fiables': 'Mercados más fiables',
    'Ligues': 'Ligas',
    'Matchs': 'Partidos',
    'Zone': 'Zona',
    'Meilleure configuration': 'Mejor configuración',
    'Motifs statistiquement solides': 'Patrones estadísticamente sólidos',
    'Les plus confirmées jusqu’ici': 'Las más confirmadas hasta ahora',
    'Prochains matchs': 'Próximos partidos',
    'Derniers résultats': 'Últimos resultados',
    'Meilleures configurations dans cette ligue': 'Mejores configuraciones en esta liga',
    'Meilleures configurations dans cette zone': 'Mejores configuraciones en esta zona',
    'Matchs de cette ligue': 'Partidos de esta liga',
    'Matchs de cette zone': 'Partidos de esta zona',
    'Lecture des marchés': 'Lectura de mercados',
    'Convergences': 'Convergencias',
    'Neutres': 'Neutros',
    'Contradictions': 'Contradicciones',
    'Profil de buts': 'Perfil de goles',
    'Cohérent': 'Coherente',
    'Incohérent': 'Incoherente',
    'Suivre': 'Seguir',
    '✓ Suivi': '✓ Siguiendo',
    'Afficher plus': 'Mostrar más',
    'Afficher les': 'Mostrar los',
    'Chargement des matchs…': 'Cargando partidos…',
    'Chargement du match…': 'Cargando partido…',
    'Chargement des mouvements…': 'Cargando movimientos…',
    'Comprendre les chiffres': 'Entender los números',
    'Langue': 'Idioma',
    'Apparence': 'Apariencia',
    'Alertes Telegram': 'Alertas de Telegram',
    'Activer les alertes': 'Activar alertas',
    'Désactiver les alertes': 'Desactivar alertas',
    'Actualiser le statut': 'Actualizar estado',
    'Charger le statut': 'Cargar estado',
    'Statut des alertes non chargé.': 'Estado de alertas no cargado.',
    'Activées': 'Activadas',
    'Désactivées': 'Desactivadas',
    'Plafond par jour': 'Límite diario',
    'Heures calmes (22 h – 8 h)': 'Horas tranquilas (22 h – 8 h)',
    'Administration — collecte': 'Administración — recolección',
    'Code administrateur': 'Código de administrador',
    'Date à collecter': 'Fecha a recolectar',
    'Se connecter': 'Iniciar sesión',
    'Se déconnecter (admin)': 'Cerrar sesión (admin)',
    'Lancer une collecte (un lot)': 'Iniciar una recolección (un lote)',
    'Tendance récente (30 j)': 'Tendencia reciente (30 días)',
    'Fraîcheur des données': 'Frescura de los datos',
    'Réglages': 'Ajustes',
    'Retour à l’accueil': 'Volver al inicio',
    '← Observatoire': '← Observatorio',
    'Tout explorer →': 'Explorar todo →',
    'Suivi ajouté.': 'Seguimiento añadido.',
    'Suivi retiré.': 'Seguimiento retirado.',
    'Alertes activées.': 'Alertas activadas.',
    'Alertes désactivées.': 'Alertas desactivadas.',
    'Outil d’analyse statistique · Réservé aux 18+ · Aucun gain garanti · Informations indicatives, pas un conseil en paris.': 'Herramienta de análisis estadístico · Solo mayores de 18 años · Sin ganancias garantizadas · Información orientativa, sin consejos de apuestas.',
  },
  ru: {
    'Observatoire des marchés': 'Обсерватория рынков',
    'Observatoire': 'Обсерватория',
    'Explorer': 'Обзор',
    'Profil': 'Профиль',
    'Configurations': 'Конфигурации',
    'Configs': 'Конфиг.',
    'Config. 3 blocs': 'Конфиг. 3 блока',
    'Config. 2 blocs': 'Конфиг. 2 блока',
    'Par bloc': 'По блоку',
    'Marchés': 'Рынки',
    'Marchés les plus fiables': 'Самые надёжные рынки',
    'Ligues': 'Лиги',
    'Matchs': 'Матчи',
    'Zone': 'Зона',
    'Meilleure configuration': 'Лучшая конфигурация',
    'Motifs statistiquement solides': 'Статистически устойчивые паттерны',
    'Les plus confirmées jusqu’ici': 'Самые подтверждённые на сегодня',
    'Prochains matchs': 'Ближайшие матчи',
    'Derniers résultats': 'Последние результаты',
    'Meilleures configurations dans cette ligue': 'Лучшие конфигурации в этой лиге',
    'Meilleures configurations dans cette zone': 'Лучшие конфигурации в этой зоне',
    'Matchs de cette ligue': 'Матчи этой лиги',
    'Matchs de cette zone': 'Матчи этой зоны',
    'Lecture des marchés': 'Чтение рынков',
    'Convergences': 'Схождения',
    'Neutres': 'Нейтральные',
    'Contradictions': 'Противоречия',
    'Profil de buts': 'Профиль голов',
    'Cohérent': 'Согласованный',
    'Incohérent': 'Несогласованный',
    'Suivre': 'Отслеживать',
    '✓ Suivi': '✓ Отслеживается',
    'Afficher plus': 'Показать ещё',
    'Afficher les': 'Показать',
    'Chargement des matchs…': 'Загрузка матчей…',
    'Chargement du match…': 'Загрузка матча…',
    'Chargement des mouvements…': 'Загрузка движений…',
    'Comprendre les chiffres': 'Понимание цифр',
    'Langue': 'Язык',
    'Apparence': 'Внешний вид',
    'Alertes Telegram': 'Оповещения Telegram',
    'Activer les alertes': 'Включить оповещения',
    'Désactiver les alertes': 'Отключить оповещения',
    'Actualiser le statut': 'Обновить статус',
    'Charger le statut': 'Загрузить статус',
    'Statut des alertes non chargé.': 'Статус оповещений не загружен.',
    'Activées': 'Включены',
    'Désactivées': 'Отключены',
    'Plafond par jour': 'Лимит в день',
    'Heures calmes (22 h – 8 h)': 'Тихие часы (22:00 – 8:00)',
    'Administration — collecte': 'Администрирование — сбор',
    'Code administrateur': 'Код администратора',
    'Date à collecter': 'Дата сбора',
    'Se connecter': 'Войти',
    'Se déconnecter (admin)': 'Выйти (админ)',
    'Lancer une collecte (un lot)': 'Запустить сбор (один батч)',
    'Tendance récente (30 j)': 'Недавняя тенденция (30 дней)',
    'Fraîcheur des données': 'Свежесть данных',
    'Réglages': 'Настройки',
    'Retour à l’accueil': 'На главную',
    '← Observatoire': '← Обсерватория',
    'Tout explorer →': 'Смотреть всё →',
    'Suivi ajouté.': 'Отслеживание добавлено.',
    'Suivi retiré.': 'Отслеживание удалено.',
    'Alertes activées.': 'Оповещения включены.',
    'Alertes désactivées.': 'Оповещения отключены.',
    'Outil d’analyse statistique · Réservé aux 18+ · Aucun gain garanti · Informations indicatives, pas un conseil en paris.': 'Инструмент статистического анализа · Только 18+ · Без гарантии выигрыша · Информационно, не совет по ставкам.',
  },
};
