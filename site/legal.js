// Pages légales de la mini-app Truevalue.
// Rendu côté serveur : chaque page est un document HTML autonome avec les mêmes
// balises méta, Open Graph, Twitter et favicon que la page d'accueil.
export const LEGAL_PAGES = ['about', 'contact', 'privacy', 'terms'];

const DEFAULT_BASE_URL = 'https://truevalue.ratdepromo80.workers.dev';

// Seule la base d'URL est dynamique : elle est échappée avant interpolation.
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}

const PAGES = {
  about: {
    title: 'À propos de Truevalue — outil statistique 18+',
    description: 'Découvrez Truevalue : l’Observatoire des marchés suit les configurations, les marchés et les résultats réels. Réservé aux majeurs, sans gain garanti.',
    intro: 'Truevalue est un outil d’analyse statistique proposé sous forme de mini-application Telegram. Son Observatoire des marchés, alimenté par Flashscore, enregistre les probabilités des matchs et mesure après coup quelles configurations et quels marchés ont réellement fonctionné.',
    sections: [
      {
        h: 'Ce que fait Truevalue',
        p: [
          'L’interface affiche les configurations observées, leurs performances passées (taux de confirmation, précision, ROI simulé), les matchs à venir et les résultats joués. Ces informations sont présentées à titre indicatif et ne constituent pas une recommandation.',
          'Les performances passées ne garantissent pas les résultats futurs : un taux calculé sur un petit nombre de matchs peut varier fortement.',
        ],
      },
      {
        h: 'À qui s’adresse l’outil',
        p: [
          'Truevalue s’adresse aux personnes majeures qui souhaitent comprendre des données de probabilités et comparer des marchés. L’accès est réservé aux 18 ans et plus.',
        ],
      },
      {
        h: 'Nature des informations',
        p: [
          'Les contenus sont fournis à titre d’information uniquement. Truevalue n’est pas un conseil en paris ni un conseil financier, et aucun gain n’est garanti. Les sources utilisées sont tierces et ne sont pas affiliées à Truevalue.',
        ],
      },
    ],
  },
  contact: {
    title: 'Nous contacter — Truevalue sur Telegram',
    description: 'Contactez Truevalue via le bot Telegram pour toute question sur cet outil statistique. Mini-app réservée aux majeurs, à but informatif, aucun gain garanti.',
    intro: 'Contactez l’administrateur via le bot Telegram pour toute question concernant Truevalue, son fonctionnement ou les présentes pages légales.',
    sections: [
      {
        h: 'Canal de contact',
        p: [
          'Le bot Telegram est le seul canal de contact public de Truevalue. Utilisez le lien ci-dessous pour joindre l’administrateur.',
        ],
        links: [{ href: 'https://t.me/truvaluebot', text: 'Ouvrir le bot Telegram @truvaluebot' }],
      },
      {
        h: 'Adresse e-mail',
        p: [
          'Aucune adresse e-mail publique n’est publiée pour ce service. Les demandes relatives à la confidentialité ou aux conditions d’utilisation peuvent être adressées via le même bot Telegram.',
        ],
      },
    ],
  },
  privacy: {
    title: 'Politique de confidentialité — Truevalue',
    description: 'Confidentialité de Truevalue : stockage local, initData Telegram vérifiée côté serveur, aucun analytics ni revente de données. Mini-app 18+, sans gain garanti.',
    intro: 'Cette page décrit les données utilisées par la mini-application Truevalue et la manière dont elles sont traitées. L’accès est réservé aux personnes majeures (18+).',
    sections: [
      {
        h: 'Données stockées sur votre appareil',
        p: [
          'L’interface utilise le stockage local du navigateur pour deux clés uniquement : <code>tv_fw2</code> pour vos suivis de configurations, marchés et ligues, et <code>tv_pref2</code> pour vos préférences (thème, plafond d’alertes, heures calmes).',
          'Ces préférences restent sur votre appareil et peuvent être supprimées à tout moment depuis les paramètres de votre navigateur.',
        ],
      },
      {
        h: 'Authentification Telegram',
        p: [
          'Lorsque l’application est ouverte depuis Telegram, les données d’initialisation (initData) sont vérifiées côté serveur. Un jeton de session signé est conservé en mémoire pendant la session en cours ; il n’est pas écrit dans le stockage local.',
        ],
      },
      {
        h: 'Sources de données et mesures',
        p: [
          'La source de données est Flashscore, récupérée côté serveur. Aucun script d’analytics ni de suivi publicitaire tiers n’est intégré à l’interface. Le serveur conserve uniquement des compteurs agrégés d’usage (authentifications Telegram réussies, suivis configurés, alertes activées et envoyées, par jour, purgés après 90 jours) pour mesurer l’usage du service ; aucun identifiant nouveau n’est créé pour ces compteurs.',
        ],
      },
      {
        h: 'Vos informations',
        p: [
          'Aucune donnée personnelle n’est vendue. Pour toute question relative à ces pratiques, contactez l’administrateur via le bot Telegram.',
        ],
        links: [{ href: 'https://t.me/truvaluebot', text: 'Contacter le bot Telegram @truvaluebot' }],
      },
    ],
  },
  terms: {
    title: 'Conditions générales d’utilisation — Truevalue',
    description: 'CGU de Truevalue : outil statistique informatif, aucun gain garanti, pas de conseil en paris. Mini-app Telegram réservée aux 18 ans et plus.',
    intro: 'Les présentes conditions d’utilisation encadrent l’accès à Truevalue, mini-application d’analyse statistique des marchés réservée aux personnes majeures.',
    sections: [
      {
        h: 'Objet de l’outil',
        p: [
          'Truevalue est un outil d’information statistique. Il présente des relevés de probabilités par match (Flashscore) et des performances passées calculées sur des résultats réels, à titre indicatif.',
        ],
      },
      {
        h: 'Absence de garantie',
        p: [
          'Les configurations, taux, précisions et ROI affichés sont calculés à partir de données externes et de résultats passés. Ils ne garantissent aucun résultat et aucun gain n’est promis.',
        ],
      },
      {
        h: 'Absence de conseil',
        p: [
          'Les contenus ne constituent ni un conseil financier ni un conseil en paris. Chaque décision relève de la seule responsabilité de l’utilisateur.',
        ],
      },
      {
        h: 'Sources tierces et disponibilité',
        p: [
          'Flashscore est une source non officielle et peut être indisponible. Les données, les fonctionnalités et les modalités d’accès peuvent évoluer, être suspendues ou être modifiées sans préavis.',
        ],
      },
      {
        h: 'Âge',
        p: [
          'L’accès à Truevalue est réservé aux personnes âgées d’au moins 18 ans.',
        ],
      },
    ],
  },
};

const LEGAL_STYLE = `
:root{--bg:#f4f5f7;--cd:#fff;--tx:#161a22;--t2:#5b6372;--bd:#e2e5eb;--ac:#2f609f;color-scheme:light}
@media(prefers-color-scheme:dark){:root{--bg:#101216;--cd:#1b1e25;--tx:#eceef3;--t2:#a4abb8;--bd:#292e38;--ac:#7ba6d4;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--tx);font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
#hd{padding:14px 16px;background:var(--cd);border-bottom:.5px solid var(--bd)}#hd h1{font-size:19px;margin:0}#hd h1 a{color:inherit;text-decoration:none}#hd p{margin:2px 0 0;font-size:12px;color:var(--t2)}
main{max-width:680px;margin:0 auto;padding:22px 18px 40px}main h2{font-size:17px;margin:26px 0 8px}main p{margin:0 0 12px;color:var(--t2)}main .intro{font-size:16px;color:var(--tx)}main a{color:var(--ac)}main code{font-size:13px;background:var(--cd);border:.5px solid var(--bd);border-radius:4px;padding:1px 4px}main .cta{display:inline-block;margin:4px 0 12px;font-weight:600}
#ft{border-top:.5px solid var(--bd);display:flex;flex-wrap:wrap;justify-content:center;gap:8px 16px;max-width:680px;margin:0 auto;padding:14px 18px 30px;font-size:12px;color:var(--t2)}#ft a{color:var(--ac);text-decoration:none}#ft a:hover{text-decoration:underline}
`;

function renderFooter() {
  return `<footer id="ft">
  <a href="/about">À propos</a>
  <a href="/contact">Contact</a>
  <a href="/privacy">Confidentialité</a>
  <a href="/terms">CGU</a>
  <a href="/">Retour à l’accueil</a>
</footer>`;
}

function renderSection(section) {
  const paragraphs = section.p.map((text) => `      <p>${text}</p>`).join('\n');
  const links = section.links
    ? `\n${section.links.map((link) => `      <a class="cta" href="${link.href}">${link.text}</a>`).join('\n')}`
    : '';
  return `    <section>\n      <h2>${section.h}</h2>\n${paragraphs}${links}\n    </section>`;
}

/**
 * Génère un document HTML complet pour une page légale.
 * @param {string} slug identifiant de page (about, contact, privacy, terms)
 * @param {string} baseUrl URL de base absolue du site
 * @returns {string} document HTML complet
 */
export function renderLegalPage(slug, baseUrl = DEFAULT_BASE_URL) {
  const page = PAGES[slug] || PAGES.about;
  const base = escapeHtml(String(baseUrl).replace(/\/+$/, ''));
  const canonical = `${base}/${slug}`;
  const image = `${base}/og-image.png`;

  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#f4f5f7">
<meta name="robots" content="noindex,nofollow">
<meta name="description" content="${page.description}">
<link rel="canonical" href="${canonical}">
<title>${page.title}</title>
<meta property="og:title" content="${page.title}">
<meta property="og:description" content="${page.description}">
<meta property="og:url" content="${canonical}">
<meta property="og:type" content="website">
<meta property="og:image" content="${image}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${page.title}">
<meta name="twitter:description" content="${page.description}">
<meta name="twitter:image" content="${image}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<style>${LEGAL_STYLE}</style>
<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': slug === 'contact' ? 'ContactPage' : 'AboutPage',
    name: page.title,
    url: canonical,
    description: page.description,
  })}</script>
</head>
<body>
<header id="hd">
  <h1><a href="/">Truevalue</a></h1>
  <p>Analyse statistique · 18+ · aucun gain garanti</p>
</header>
<main id="app">
  <p class="intro">${page.intro}</p>
${page.sections.map(renderSection).join('\n')}
</main>
${renderFooter()}
</body>
</html>`;
}
