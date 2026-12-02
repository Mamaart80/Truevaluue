// Surface /api/v2 : constructions de réponses contractuelles, sans clé interne ni score inventé.
// Toutes les valeurs absentes restent null ; aucun chiffre n'est affiché sans son effectif.

const MIN_SAMPLE = 30;
const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

function matchInfo(row) {
  return {
    home: row?.home ?? null,
    away: row?.away ?? null,
    league: row?.league ?? null,
    kickoff: row?.date ?? null,
  };
}

function freshness(row, heartbeats = null) {
  const markets = Array.isArray(row?.markets) ? row.markets : [];
  const bf = markets
    .filter((m) => Number.isFinite(m.bf_age_seconds ?? m.age_seconds))
    .map((m) => m.bf_age_seconds ?? m.age_seconds);
  const pm = markets.filter((m) => Number.isFinite(m.pm_age_seconds)).map((m) => m.pm_age_seconds);
  const heartbeatAge = (name) =>
    Number.isFinite(heartbeats?.[name])
      ? Math.max(0, Math.floor((Date.now() - heartbeats[name]) / 1000))
      : null;
  return {
    betfair_age_s: bf.length ? Math.min(...bf) : heartbeatAge('betfair'),
    polymarket_age_s: pm.length ? Math.min(...pm) : heartbeatAge('polymarket'),
  };
}

function cardFromSignal(s, row, showPmLinks = true, heartbeats = null) {
  const reco = s?.recommendation || {};
  const spread = Number.isFinite(reco.pm_spread_pts) ? reco.pm_spread_pts : null;
  const net = Number.isFinite(s.net_edge_pp) ? s.net_edge_pp : null;
  const ecart = net !== null && spread !== null ? round1(net + spread) : null;
  const type =
    s.category === 'movement'
      ? 'mv'
      : s.category === 'contradiction'
      ? 'ct'
      : s.category === 'flow'
      ? 'flow'
      : 'net';
  const card = {
    id: s.id,
    type,
    match: matchInfo(row),
    marche: s.market_short || s.market || null,
    issue: s.side_label || s.title || null,
    betfair_pct: Number.isFinite(reco.bf_pct) ? round1(reco.bf_pct) : null,
    polymarket_pct: Number.isFinite(reco.pm_exec_pct) ? round1(reco.pm_exec_pct) : Number.isFinite(reco.pm_pct) ? round1(reco.pm_pct) : null,
    ecart_pts: ecart,
    spread_pts: spread,
    valeur_nette_pts: net,
    niveau: s.niveau ?? null,
    niveau_label: s.niveau_label || 'Indisponible',
    liquidite_polymarket_usd: Number.isFinite(s.pm_liquidity) ? s.pm_liquidity : null,
    volume_betfair_eur: Number.isFinite(s.total_volume_bf) ? s.total_volume_bf : null,
    fixture_key: s.fixture_key || row?.fixture_key || null,
    fraicheur: freshness(row, heartbeats),
    pm_url: showPmLinks ? s.pm_url || null : null,
  };
  if (type === 'mv') {
    card.variation = {
      classe: s.signal_type ?? null,
      cote_ouverture: null,
      cote_actuelle: null,
      delta_prob_pts: Number.isFinite(s.prob_delta_pp) ? s.prob_delta_pp : null,
      base: 'ouverture_actuel',
    };
    card.polymarket_change_24h_pts = Number.isFinite(s.config_summary?.axes?.variation?.pm_change_1d_pts)
      ? s.config_summary.axes.variation.pm_change_1d_pts
      : null;
  }
  if (type === 'ct') {
    card.causes = Array.isArray(s.causes) ? s.causes : [];
  }
  if (type === 'flow') {
    card.flux = {
      type: s.signal_type ?? null,
      direction: s.direction ?? null,
      detail: s.detail ?? null,
    };
  }
  return card;
}

function indexRows(configurations) {
  return new Map(
    (Array.isArray(configurations?.rows) ? configurations.rows : []).map((r) => [r.fixture_key, r])
  );
}

// Les convergences sont calculées par le moteur (axes.concordance) mais n'étaient
// pas exposées : ce sont des accords Betfair × Polymarket sur un même marché,
// pas des écarts. Elles redeviennent visibles comme carte d'analyse (type `conv`).
export function buildConvergenceCards(configurations, heartbeats = null) {
  const rows = Array.isArray(configurations?.rows) ? configurations.rows : [];
  const cards = [];
  for (const row of rows) {
    const items = (row.axes?.concordance?.items || []).filter((i) => i.status === 'convergence');
    if (items.length === 0) continue;
    const agree = (row.markets || []).filter(
      (m) => m.source_bf && m.source_pm && m.favorite && m.favorite === m.pm_favorite
    );
    const m = agree[0] || null;
    cards.push({
      id: `conv::${row.fixture_key}`,
      type: 'conv',
      fixture_key: row.fixture_key,
      match: matchInfo(row),
      marche: m?.short || null,
      issue: m?.favorite || null,
      betfair_pct: Number.isFinite(m?.favorite_pct) ? round1(m.favorite_pct) : null,
      polymarket_pct: Number.isFinite(m?.pm_favorite_pct) ? round1(m.pm_favorite_pct) : null,
      ecart_pts: null,
      spread_pts: null,
      valeur_nette_pts: null,
      niveau: null,
      niveau_label: 'Non applicable',
      liquidite_polymarket_usd: Number.isFinite(row.pm_liquidity) ? row.pm_liquidity : null,
      volume_betfair_eur: Number.isFinite(row.total_volume_bf) ? row.total_volume_bf : null,
      fraicheur: freshness(row, heartbeats),
      pm_url: null,
      convergences: items.map((i) => ({ cause: i.cause || i.pair, detail: i.detail })),
      nombre_convergences: items.length,
    });
  }
  return cards;
}

export function buildEcarts({ signals, configurations, type = 'all', showPmLinks = true, heartbeats = null } = {}) {
  const byKey = indexRows(configurations);
  const all = Array.isArray(signals?.all_signals) ? signals.all_signals : [];
  const wanted = ['all', 'net', 'mv', 'ct', 'conv', 'flow'].includes(type) ? type : 'all';
  const cards = [
    ...all.map((s) => cardFromSignal(s, byKey.get(s.fixture_key), showPmLinks, heartbeats)),
    ...buildConvergenceCards(configurations, heartbeats),
  ].filter((c) => wanted === 'all' || c.type === wanted);
  // Tri public : valeur nette décroissante puis liquidité (brief 2.4).
  cards.sort(
    (a, b) =>
      (b.valeur_nette_pts ?? -Infinity) - (a.valeur_nette_pts ?? -Infinity) ||
      (b.liquidite_polymarket_usd ?? 0) - (a.liquidite_polymarket_usd ?? 0)
  );
  return {
    ok: true,
    type: wanted,
    total: cards.length,
    ecarts: cards,
  };
}

export function buildEcartDetail({ id, signals, configurations, gapStore, showPmLinks = true, heartbeats = null } = {}) {
  const byKey = indexRows(configurations);
  const all = Array.isArray(signals?.all_signals) ? signals.all_signals : [];
  const signal = all.find((item) => item.id === id) || null;
  const convergence = signal
    ? null
    : buildConvergenceCards(configurations, heartbeats).find((c) => c.id === id) || null;
  if (!signal && !convergence) return null;
  const card = convergence || cardFromSignal(signal, byKey.get(signal.fixture_key), showPmLinks, heartbeats);
  const row = byKey.get(card.fixture_key || signal?.fixture_key) || null;
  const markets = (row?.markets || []).map((m) => ({
    marche: m.short || m.market,
    issue: m.favorite || null,
    betfair_pct: Number.isFinite(m.favorite_pct) ? round1(m.favorite_pct) : null,
    polymarket_pct: Number.isFinite(m.pm_favorite_pct) ? round1(m.pm_favorite_pct) : null,
    volume_betfair_eur: Number.isFinite(m.volume_bf) ? m.volume_bf : null,
    liquidite_polymarket_usd: Number.isFinite(m.liquidity_pm) ? m.liquidity_pm : null,
  }));
  const market = signal?.market || signal?.market_short || card.marche || '1x2';
  const side = signal?.side_label || card.issue || null;
  const historique = gapStore
    ? gapStore.series(signal?.fixture_key || card.fixture_key, market, side, { limit: 40 })
    : [];
  return {
    ok: true,
    ...card,
    toutes_issues: markets,
    historique_ecart: historique,
    source_historique: historique.length ? 'gap_snapshots' : 'aucune donnée',
  };
}

export function buildMatchs({ configurations, q = '' } = {}) {
  const needle = String(q || '').trim().toLocaleLowerCase('fr');
  const rows = (Array.isArray(configurations?.rows) ? configurations.rows : []).filter((r) => {
    if (!needle) return true;
    return [r.home, r.away, r.league].some((v) =>
      String(v || '').toLocaleLowerCase('fr').includes(needle)
    );
  });
  return {
    ok: true,
    total: rows.length,
    matchs: rows.map((r) => ({
      fixture_key: r.fixture_key,
      home: r.home ?? null,
      away: r.away ?? null,
      league: r.league ?? null,
      kickoff: r.date ?? null,
      has_betfair: (r.markets || []).some((m) => m.source_bf),
      has_polymarket: Boolean(r.pm_matched) || (r.markets || []).some((m) => m.source_pm),
    })),
  };
}

export function buildBilan({ calibrationReport, signals, periode = '30' } = {}) {
  const summary = calibrationReport?.summary || {};
  const nBrier = summary.settled_matches ?? summary.settled ?? 0;
  // `CalibrationStore.report()` expose `observations`, pas `results` : sans ce
  // repli la liste des signaux clôturés était toujours vide et le taux retombait
  // sur un 0 inventé côté interface.
  const observations = Array.isArray(calibrationReport?.observations)
    ? calibrationReport.observations
    : Array.isArray(calibrationReport?.results)
    ? calibrationReport.results
    : [];
  const decidedObservation = (o) => o?.reco_result === 'win' || o?.reco_result === 'loss';
  const resultatOf = (o) =>
    o?.reco_result === 'push' || o?.signal_result === 'push'
      ? 'Remboursé'
      : o?.reco_result === 'loss' || o?.signal_result === 'loss'
      ? 'Infirmé'
      : o?.reco_result === 'win' || o?.signal_result === 'win'
      ? 'Confirmé'
      : null;
  const decided = observations.filter((o) => o?.status === 'settled' && decidedObservation(o));
  const decidedWon = decided.filter((o) => o.reco_result === 'win').length;
  const computedRate = decided.length ? round1((decidedWon / decided.length) * 100) : null;
  const jours = Number(periode);
  const cutoff =
    periode === 'all' || !Number.isFinite(jours) ? null : Date.now() - jours * 86_400_000;
  const inPeriod = (o) => {
    if (cutoff === null) return true;
    const at = Date.parse(String(o?.date || ''));
    return Number.isFinite(at) && at >= cutoff;
  };
  const scoreOf = (o) =>
    o?.score ||
    o?.final_score ||
    (Number.isFinite(o?.home_score) && Number.isFinite(o?.away_score)
      ? `${o.home_score}-${o.away_score}`
      : null);
  const derniersResultats = observations
    .filter((o) => inPeriod(o) && resultatOf(o) && (o.status === 'settled' || o.status === 'push'))
    .sort((a, b) => (Date.parse(String(b.date || '')) || 0) - (Date.parse(String(a.date || '')) || 0))
    .slice(0, 20)
    .map((o) => ({
      match: [o.home, o.away].filter(Boolean).join(' – ') || o.fixture_key || null,
      issue: o.market_short || o.market || null,
      score: scoreOf(o),
      date: o.date || null,
      resultat: resultatOf(o),
    }));
  const tauxConfirmation = Number.isFinite(summary.signal_confirmation_rate_pct)
    ? summary.signal_confirmation_rate_pct
    : Number.isFinite(summary.reco_win_rate_pct)
    ? summary.reco_win_rate_pct
    : computedRate;
  const types = (Array.isArray(calibrationReport?.by_category) ? calibrationReport.by_category : [])
    .filter((c) => ['executable', 'movement', 'flow', 'contradiction'].includes(c.category))
    .map((c) => {
      const n = c.confirmation_n ?? c.decided ?? 0;
      const hasOdds = (c.roi_n ?? 0) > 0;
      const libelles = {
        executable: 'Écarts nets',
        movement: 'Mouvements Betfair depuis l’ouverture',
        flow: 'Flux & retards Betfair × Polymarket',
        contradiction: 'Contradictions',
      };
      return {
        type: c.category,
        libelle: libelles[c.category] || c.category,
        n,
        taux_confirmation_pct: c.confirmation_rate_pct ?? null,
        sample_warning: n < MIN_SAMPLE ? 'échantillon trop faible' : null,
        // Les types sans cote n'ont pas de rendement : valeur null, jamais 0.
        rendement_theorique_u: hasOdds ? c.roi_u ?? null : null,
        roi_n: hasOdds ? c.roi_n : 0,
      };
    });
  const roiN = summary.reco_roi_n ?? 0;
  return {
    ok: true,
    periode,
    precision: {
      taux_confirmation: Number.isFinite(tauxConfirmation) ? tauxConfirmation : null,
      betfair_brier: summary.brier_bf ?? null,
      polymarket_brier: summary.brier_pm ?? null,
      n: nBrier,
      sample_warning: nBrier < MIN_SAMPLE ? 'échantillon trop faible' : null,
    },
    fiabilite: types,
    rendement_theorique: {
      unites: summary.reco_roi_u ?? null,
      roi_n: roiN,
      avertissement: 'Mise fixe 1 u, hors frais. Échantillon limité, aucune garantie de gain.',
      sample_warning: roiN < MIN_SAMPLE ? 'échantillon trop faible' : null,
    },
    derniers_resultats: derniersResultats,
    niveaux: (signals?.counts || {}),
  };
}

function newestCacheAge(cache) {
  let newest = null;
  if (cache && typeof cache.values === 'function') {
    for (const entry of cache.values()) {
      const at = entry?.at ?? entry?.fetchedAtMs ?? null;
      if (!Number.isFinite(at)) continue;
      const age = Math.max(0, Math.floor((Date.now() - at) / 1000));
      if (newest === null || age < newest) newest = age;
    }
  }
  return newest;
}

// Repli après redémarrage : le cache HTTP est en mémoire, mais la dernière
// collecte réussie est conservée dans store-meta.json (Cloudflare KV).
function heartbeatAge(calibration, name) {
  const beats = calibration?.getSourceHeartbeats?.() || {};
  const at = beats?.[name];
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.floor((Date.now() - at) / 1000));
}

export function buildSourcesStatus({ cfg, scraper, polymarket, espn, sportscore, calibration, gapStore } = {}) {
  const staleSecs = Number.isFinite(cfg?.sourceStaleSecs) ? cfg.sourceStaleSecs : 600;
  const mk = (nom, age, detail = null) => ({
    nom,
    age_s: age,
    etat: age === null ? 'panne' : age > staleSecs ? 'retard' : 'ok',
    detail,
  });
  const bfAges = [];
  for (const key of ['1x2', 'over-under-2-5', 'btts', 'half-time']) {
    const c = typeof scraper?.cached === 'function' ? scraper.cached(key) : null;
    if (c && Number.isFinite(c.ageSeconds)) bfAges.push(c.ageSeconds);
  }
  const bfAge = bfAges.length ? Math.min(...bfAges) : heartbeatAge(calibration, 'betfair');
  const pmAge = newestCacheAge(polymarket?.cache) ?? heartbeatAge(calibration, 'polymarket');
  const espnAge = newestCacheAge(espn?.cache) ?? heartbeatAge(calibration, 'espn');
  const ssAge = newestCacheAge(sportscore?.cache) ?? heartbeatAge(calibration, 'sportscore');
  const sources = [
    mk('betfair', bfAge, bfAge === null ? 'aucune donnée en cache' : null),
    mk('polymarket', pmAge, cfg?.polymarketEnabled === false ? 'source désactivée' : null),
    mk('espn', espnAge, cfg?.espnEnabled === false ? 'source désactivée' : null),
    mk('sportscore', ssAge, cfg?.sportscoreDisabled ? 'source désactivée' : null),
  ];
  return {
    ok: true,
    sources,
    seuil_retard_s: staleSecs,
    persistance: calibration?.getPersistenceStatus?.() || { etat: 'indisponible', erreur_persistance: null },
    stockage: {
      backend: cfg?.storageBackend || 'local',
      mode_cron: cfg?.syncMode || 'internal',
      supabase: cfg?.storageBackend === 'supabase'
        ? {
            actif: Boolean(cfg?.supabaseUrl && cfg?.supabaseServiceKey),
          }
        : null,
    },
    snapshots: gapStore?.status?.() || null,
  };
}

// Écrit un instantané réel à chaque synchronisation (jamais de courbe simulée).
export function recordGapSnapshots(sources, rows) {
  const store = sources?.gapStore;
  if (!store) return 0;
  const list = Array.isArray(rows) ? rows : [];
  const comparedList = list.map((row) => ({ fixture_key: row?.fixture_key, markets: row?.markets || [] }));
  const count =
    typeof store.recordBatch === 'function'
      ? store.recordBatch(comparedList)
      : comparedList.reduce((n, compared) => n + store.recordCompared(compared), 0);
  store.purge();
  return count;
}
