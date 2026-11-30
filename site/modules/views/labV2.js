import { state } from '../state.js';
import { openSheet } from '../ui/sheet.js';
import { esc, f1, pct, pval, int, bar, sourceBanner, FOOT, skeleton, errorState } from '../ui/format.js';

const VUES = [
  ['general', 'Général'],
  ['matchs', 'Matchs'],
  ['configurations', 'Configurations'],
  ['performance', 'Performance'],
  ['convergences', 'Convergences'],
  ['contradictions', 'Contradictions'],
  ['movements', 'Mouvements'],
  ['patterns', 'Motifs'],
  ['compare', 'Comparateur'],
];

const MARKETS = [
  ['1x2', '1X2'],
  ['btts', 'BTTS'],
  ['half-time', 'Mi-temps'],
  ['over-under-1-5', 'O/U 1,5'],
  ['over-under-2-5', 'O/U 2,5'],
  ['over-under-3-5', 'O/U 3,5'],
];

const LABELS = Object.fromEntries(VUES);
const PAGE_SIZE = 20;

const labelOf = (key) => MARKETS.find(([k]) => k === key)?.[1] || key || '—';

function header() {
  const d = state.data.lv2 || {};
  return `<div class="r" style="margin-bottom:10px"><div class="mt" style="font-size:18px">Laboratoire v2</div>
    <button type="button" class="ch" data-tab="${esc(state.originTab || 'ec')}">← Retour</button></div>
  <div class="seg" style="margin-bottom:10px">${VUES.map(([v, label]) =>
    `<button type="button" aria-pressed="${state.labVue === v ? 'true' : 'false'}" class="ch${state.labVue === v ? ' on' : ''}" data-lv2="${v}">${label}</button>`
  ).join('')}</div>
  ${sourceBanner(state.data.sources?.sources)}
  <div class="sm" style="margin-bottom:10px">Version : <b>${esc(d.version || '—')}</b> · source unique : Flashscore.</div>`;
}

function quickCard(label, value, vue, hint) {
  return `<button type="button" class="lv2-card" data-lv2="${vue}">
    <span class="sm">${esc(label)}</span><b>${esc(value)}</b><span class="sm">${esc(hint)} →</span>
  </button>`;
}

function general(d) {
  const src = d.source || {};
  const coverage = d.couverture || {};
  const total = Math.max(1, Number(d.observations) || 0);
  return `<div class="cd"><div class="mt">Vue générale</div>
    <div class="gr" style="margin-top:8px">
      <div><span class="sm">Observations</span><b>${int(d.observations)}</b></div>
      <div><span class="sm">Signatures complètes</span><b>${int(d.signatures_completes)}</b></div>
      <div><span class="sm">Profils incohérents</span><b>${int(d.profils_incoherents)}</b></div>
      <div><span class="sm">Source</span><b>${src.active ? 'active' : 'inactive'}</b></div>
      <div><span class="sm">Appels API</span><b>${int(src.calls)}</b></div>
      <div><span class="sm">Période</span><b style="font-size:13px">${esc(d.periode?.min || '—')} → ${esc(d.periode?.max || '—')}</b></div>
    </div>
    <div class="sm">Géo ${esc(src.geo || '—')} · délai ${int(src.delayMs)} ms · tous les matchs couvrant les 6 marchés Lab.</div>
    ${src.active ? '' : '<div class="bn warn" role="status">Collecte désactivée : FLASHSCORE_ENABLED=0. Réactivez-la puis relancez la collecte (admin).</div>'}
    ${src.blocked ? '<div class="bn warn" role="status">Flashscore a refusé la collecte (403) : reprise automatique après 30 min.</div>' : ''}
  </div>
  <div class="cd"><div class="mt">Explorer les données</div>
    <div class="gr" style="grid-template-columns:repeat(2,minmax(0,1fr))">
      ${quickCard('Matchs', int(d.observations), 'matchs', 'Voir les matchs enregistrés')}
      ${quickCard('Signatures', int(d.signatures_completes), 'configurations', 'Voir les configurations')}
      ${quickCard('Marchés', int(Object.keys(coverage).length), 'performance', 'Voir la performance')}
      ${quickCard('Motifs', '—', 'patterns', 'Tester les signatures')}
      ${quickCard('Comparateur', int(state.labCompare.length), 'compare', 'Ouvrir la sélection')}
    </div>
  </div>
  <div class="cd"><div class="mt">Couverture par marché</div>
    ${MARKETS.map(([key, label]) => `<button type="button" class="lv2-market" data-lv2-market="${key}">
      ${bar(label, (coverage[key] || 0) / total * 100, 'var(--ac)', int(coverage[key]))}
      <span class="sm">Filtrer les configurations sur ${esc(label)} →</span>
    </button>`).join('')}
    <div class="sm">Un marché absent reste indisponible : aucune valeur n’est inventée.</div>
  </div>`;
}

function verifiedTag(verified) {
  if (verified === true) return '<span class="tag ok">vérifié</span>';
  if (verified === false) return '<span class="tag wa">en désaccord</span>';
  return '<span class="tag ac">non vérifié</span>';
}

function matchCard(m, i) {
  const signature = typeof m.signature === 'string' ? m.signature : m.signature?.code;
  const complet = m.complet ?? m.signature?.complet;
  const score = m.score
    ? `<span class="tag ok" style="font-size:15px">${esc(m.score)}</span>`
    : '<span class="tag wa">score en attente</span>';
  const fav = m.favori;
  return `<div class="rw" style="display:block">
    <div class="r"><b>${esc(m.home || '—')} – ${esc(m.away || '—')}</b>${score}${detailButton('matchs', m, i)}</div>
    <div class="sm">${esc(m.date || '—')} · ${esc(m.league || '—')} · MT ${esc(m.miTemps || '—')} · ${int(m.marches)} marché(s) · ${verifiedTag(m.verified)}</div>
    ${fav ? bar(`${fav.label} (favori)`, fav.probPct, 'var(--ac)', pct(fav.probPct)) : ''}
    <div class="sm">Signature ${esc(signature || '—')}${complet ? ' · complète' : ''}</div>
  </div>`;
}

function matchs(d) {
  const found = d.matchs || [];
  const rows = found.filter(matchQuery);
  const page = withPage(rows);
  const limitNote = found.length < (d.total || 0) ? ' · 200 premiers affichés, affinez les filtres' : '';
  return `<div class="cd">
    ${selectFilter('data-lab-match-filter', 'tri', 'Tri', [['date-desc', 'Date ↓'], ['date-asc', 'Date ↑']], state.labMatchTri)}
    ${selectFilter('data-lab-match-filter', 'date', 'Date', [['all', 'Toutes les dates'], ...(d.dates || []).map((v) => [v, v])], state.labMatchDate)}
    ${selectFilter('data-lab-match-filter', 'league', 'Ligue', [['all', 'Toutes les ligues'], ...(d.leagues || []).map((v) => [v, v])], state.labMatchLeague)}
    ${selectFilter('data-lab-match-filter', 'source', 'Source', [['flashscore', 'Flashscore'], ['all', 'Toutes (historique inclus)']], state.labMatchSource)}
    <input data-lab-query="1" type="search" value="${esc(state.labQuery)}" placeholder="Rechercher une équipe, une ligue, une signature…" aria-label="Rechercher dans les matchs du Lab v2" style="margin-top:8px">
    <div class="sm" style="margin-top:8px">${int(d.total)} match(s)${limitNote}</div>
  </div>
  <div class="cd"><div class="mt">Matchs enregistrés</div>
    <div>${page.visible.length ? page.visible.map(matchCard).join('') : '<div class="empty">Aucun match pour ces filtres.</div>'}
    ${page.more}</div>
  </div>`;
}

function selectFilter(attr, key, label, values, current) {
  return `<label class="sm" style="display:inline-block;margin-right:8px">${esc(label)}
    <select ${attr}="${esc(key)}" style="font:inherit;color:inherit;background:var(--bg);border:.5px solid var(--bd);border-radius:10px;padding:4px">
      ${values.map(([v, l]) => `<option value="${esc(v)}"${String(current) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('')}
    </select></label>`;
}

function filters(d) {
  const f = state.labFiltres;
  const sel = (name, values, current) => selectFilter('data-lab-filter', name, name, values, current);
  return `<div class="cd">${sel('balanced', [['all', 'Tous drapeaux'], ['1', 'Équilibrés'], ['0', 'Non équilibrés']], f.balanced)}
    ${sel('intensity', [['all', 'Toutes intensités'], ['equilibre', 'Équilibre'], ['faible', 'Faible'], ['moderee', 'Modérée'], ['forte', 'Forte'], ['extreme', 'Extrême']], f.intensity)}
    ${sel('market', [['all', 'Tous marchés'], ...MARKETS], f.market)}
    ${sel('minN', [[50, 'n ≥ 50'], [100, 'n ≥ 100'], [200, 'n ≥ 200']], f.minN)}
    <input data-lab-query="1" type="search" value="${esc(state.labQuery)}" placeholder="Rechercher un code, un marché, une ligue…" aria-label="Rechercher dans le Lab v2" style="margin-top:8px">
    <div class="r"><div class="sm">${int(d.configurations?.length)} configuration(s) · catalogue ${int(d.catalogue?.length)} / 72.</div>
      <button type="button" class="ch" data-lv2-reset>Réinitialiser</button></div>
  </div>`;
}

function matchQuery(row) {
  const q = state.labQuery.trim().toLocaleLowerCase('fr');
  if (!q) return true;
  return JSON.stringify(row || {}).toLocaleLowerCase('fr').includes(q);
}

function withPage(rows) {
  const visible = state.labShowAll ? rows : rows.slice(0, PAGE_SIZE);
  const more = rows.length > PAGE_SIZE
    ? `<button type="button" class="btn sc" data-lv2-more>${state.labShowAll ? 'Afficher moins' : `Afficher les ${int(rows.length - PAGE_SIZE)} autres`}</button>`
    : '';
  return { visible, more };
}

// Clé stable : l'index de la liste filtrée ne doit pas désigner une autre ligne.
export function detailKey(kind, row, index) {
  if (kind === 'configurations' || kind === 'patterns' || kind === 'compare') return row?.code ?? `i${index}`;
  if (kind === 'markets') return row?.marche || row?.market || row?.['marché'] || `i${index}`;
  if (kind === 'cells') return row ? `${row.market}||${row.league}` : `i${index}`;
  if (kind === 'movements') return row ? `${row.fixtureId}|${row.market}|${row.side}` : `i${index}`;
  if (kind === 'matchs') return row ? `${row.fixtureId}|${row.date}` : `i${index}`;
  return row?.fixtureId ?? `i${index}`;
}

function detailButton(kind, row, index) {
  return `<button type="button" class="ch" data-lv2-detail="${esc(`${kind}:${detailKey(kind, row, index)}`)}">Détail</button>`;
}

function rowActions(kind, row, index, code) {
  return `<div class="r" style="margin-top:6px">${detailButton(kind, row, index)}
    ${code ? `<button type="button" class="ch" data-lv2-compare="${esc(code)}">Comparer</button>` : ''}</div>`;
}

function configurations(d) {
  const rows = (d.configurations || []).filter(matchQuery);
  const page = withPage(rows);
  return filters(d) + `<div class="cd"><div class="mt">Signatures observées</div>
    <div>${page.visible.length ? page.visible.map((s, i) => `<div class="rw" style="display:block">
      <div class="r"><b>${esc(s.code)}</b><span class="tag ${s.statut === 'exploitable' ? 'ok' : 'wa'}">${esc(s.statut)}</span></div>
      <div class="sm">n=${int(s.n)} · ${esc(s.complete ? 'complète' : 'partielle')} · ${esc(s.periode?.min || '—')} → ${esc(s.periode?.max || '—')} · favori confirmé ${int(s.favori_confirmations)} · taux ${pct(s.taux)} · IC [${f1(s.ic95?.[0])} ; ${f1(s.ic95?.[1])}]</div>
      <div class="sm">Drapeaux : ${Object.entries(s.flags || {}).filter(([, v]) => v !== null).map(([k, v]) => `${esc(k)}=${v ? 'oui' : 'non'}`).join(' · ') || '—'}</div>
      ${rowActions('configurations', s, i, s.code)}
    </div>`).join('') : '<div class="empty">Aucune configuration pour ces filtres.</div>'}
    ${page.more}</div>
  </div>`;
}

function performance(d) {
  const warning = d.avertissement ? `<div class="bn warn" role="status">${esc(d.avertissement)}</div>` : '';
  const markets = Object.entries(d.par_marche || {}).filter(([key, m]) => matchQuery({ market: key, ...m }));
  const cells = (d.par_ligue_et_marche?.cells || []).filter(matchQuery);
  const cellPage = withPage(cells);
  const roi = d.roi_indicatif || {};
  return warning + `<div class="cd"><div class="mt">Performance par marché</div>
    <div>${markets.length ? markets.map(([key, m], i) => `<div class="rw" style="display:block">
      <div class="r"><b>${esc(key)}</b><span class="tag ${m.status === 'exploitable' ? 'ok' : 'wa'}">${esc(m.status)}</span></div>
      <div class="sm">n=${int(m.n)} · favori ${esc(m.favorite || '—')} · taux ${pct(m.taux)} · IC [${f1(m.ic95?.[0])} ; ${f1(m.ic95?.[1])}] · Brier ${f1(m.brier)} · log-loss ${f1(m.logloss)} · base ${pct(m.baseRate)}</div>
      <div class="sm">Calibration : ${(m.calibration || []).map((b) => `${esc(b.tranche)} ${pct(b.annoncePct)}→${pct(b.observePct)} (n=${int(b.n)})`).join(' · ') || '—'}</div>
      ${rowActions('markets', { ...m, marche: key }, i)}
      <button type="button" class="ch" data-lv2-market="${esc(key)}" data-lv2-view="configurations">Voir les configurations</button>
    </div>`).join('') : '<div class="empty">Aucune donnée réglée.</div>'}</div>
  </div>
  <div class="cd"><div class="mt">Marché × ligue</div>
    <div class="sm">Seuil minimal ${int(d.par_ligue_et_marche?.minLeagueN)} matchs · ${int(d.par_ligue_et_marche?.testsExplored)} test(s) · FDR appliquée.</div>
    ${cellPage.visible.map((c, i) => `<div class="rw" style="display:block"><div><b>${esc(c.market)} · ${esc(c.league)}</b>
      <div class="sm">n=${int(c.n)} · ${esc(c.status)} · taux ${pct(c.taux)} · q=${pval(c.qValue)}${c.significant ? ' · significatif' : ''}</div></div>
      ${detailButton('cells', c, i)}</div>`).join('') || '<div class="empty">Aucune cellule au-dessus du seuil.</div>'}
    ${cellPage.more}</div>
  </div>
  <div class="cd"><div class="mt">ROI indicatif</div><div class="sm">${int(roi.staked)} pari(s) simulé(s) · ${pct(roi.roiPct)} · ${esc(roi.avertissement || '')}</div></div>`;
}

function listView(title, items, keys, kind) {
  const rows = items.filter(matchQuery);
  const page = withPage(rows);
  return `<div class="cd"><div class="mt">${esc(title)}</div>
    <div>${page.visible.length ? page.visible.map((i, idx) => `<div class="rw" style="display:block">
      <div class="r"><b>${esc(i.home || '—')} – ${esc(i.away || '—')}</b>${detailButton(kind, i, idx)}</div>
      <div class="sm">${esc(i.league || '')} · ${esc(String(i.date || '').slice(0, 10))} · ${keys.map((k) => `${esc(k)} ${typeof i[k] === 'boolean' ? (i[k] ? 'oui' : 'non') : int(i[k])}`).join(' · ')}</div>
      ${rowActions(kind, i, idx, i.code)}
    </div>`).join('') : '<div class="empty">Aucun élément pour cette recherche.</div>'}
    ${page.more}</div>
  </div>`;
}

function movements(d) {
  const rows = (d.items || []).filter(matchQuery);
  const page = withPage(rows);
  return `<div class="cd"><div class="mt">Mouvements ouverture → clôture</div>
    <div>${page.visible.length ? page.visible.map((i, idx) => `<div class="rw" style="display:block">
      <div class="r"><b>${esc(i.home || '—')} – ${esc(i.away || '—')}</b>${detailButton('movements', i, idx)}</div>
      <div class="sm">${esc(labelOf(i.market))} · ${esc(i.side)} · ${esc(i.state)} · ${pct(i.openPct)} → ${pct(i.closePct)} (${f1(i.deltaPp)} pts, ${int(i.snapshots)} snapshots)</div>
      ${rowActions('movements', i, idx, i.code)}
    </div>`).join('') : '<div class="empty">Au moins deux snapshots sont nécessaires par match.</div>'}
    ${page.more}</div>
  </div>`;
}

function patterns(d) {
  const rows = (d.motifs || []).filter(matchQuery);
  const page = withPage(rows);
  const warning = d.avertissement ? `<div class="bn warn" role="status">${esc(d.avertissement)} · ${int(d.testsExplored)} test(s) exploré(s).</div>` : '';
  return warning + `<div class="cd"><div class="mt">Motifs candidats</div>
    <div>${page.visible.length ? page.visible.map((m, i) => `<div class="rw" style="display:block">
      <div class="r"><b>${esc(m.code)}</b><span class="tag ${m.significant ? 'ok' : 'wa'}">${m.significant ? 'significatif' : 'à confirmer'}</span></div>
      <div class="sm">n=${int(m.n)} · réussites ${int(m.hits)} · taux ${pct(m.taux)} · p=${pval(m.p)} · q=${pval(m.qValue)}</div>
      ${rowActions('patterns', m, i, m.code)}
      <button type="button" class="ch" data-lv2-code="${esc(m.code)}">Voir la configuration</button>
    </div>`).join('') : '<div class="empty">Aucun motif avec un échantillon suffisant.</div>'}
    ${page.more}</div>
  </div>`;
}

function compare(d) {
  const codes = state.labCompare || [];
  const rows = (d.comparaison || []).filter(matchQuery);
  const page = withPage(rows);
  return `<div class="cd"><div class="mt">Comparateur</div>
    <div class="sm">Sélection : ${codes.length ? codes.map((c) => `<button type="button" class="lv2-chip" data-lv2-remove="${esc(c)}">${esc(c)} ✕</button>`).join(' ') : 'aucune'}</div>
    <div id="lv2-compare-list" style="margin-top:8px">${page.visible.length ? page.visible.map((c, i) => `<div class="rw" style="display:block">
      <div class="r"><b>${esc(c.code)}</b>${detailButton('compare', c, i)}</div>
      <div class="sm">n=${int(c.n)} · favori ${esc(c.favori || '—')} · taux ${pct(c.taux_confirmation)}</div>
      ${rowActions('compare', c, i, c.code)}
      <button type="button" class="ch" data-lv2-code="${esc(c.code)}">Voir la configuration</button>
    </div>`).join('') : '<div class="empty">Ajoutez des configurations depuis l’onglet Configurations ou une fiche détail.</div>'}
    ${page.more}</div>
  </div>`;
}

function contentFor(d) {
  return ({
    general: () => general(d),
    configurations: () => configurations(d),
    performance: () => performance(d),
    convergences: () => listView('Convergences (accord entre bookmakers)', d.items || [], ['convergences', 'neutrals', 'contradictions'], 'convergences'),
    contradictions: () => listView('Contradictions', d.items || [], ['contradictions', 'profil_incoherent'], 'contradictions'),
    movements: () => movements(d),
    matchs: () => matchs(d),
    patterns: () => patterns(d),
    compare: () => compare(d),
  }[state.labVue] || general)();
}

function content() {
  const d = state.data.lv2;
  return `<div id="lv2-list">${d ? contentFor(d) : errorState('Laboratoire v2 indisponible.')}</div>`;
}

export function refreshLabList() {
  const target = document.getElementById('lv2-list');
  if (!target || !state.data.lv2) return;
  // La recherche est dans le conteneur remplacé : garder le focus et le curseur.
  const active = document.activeElement;
  const keepFocus = active?.dataset?.labQuery !== undefined;
  const value = keepFocus ? active.value : null;
  const start = keepFocus ? active.selectionStart : null;
  const end = keepFocus ? active.selectionEnd : null;
  target.innerHTML = contentFor(state.data.lv2);
  if (!keepFocus) return;
  const input = target.querySelector('[data-lab-query]');
  if (!input) return;
  if (value !== null) input.value = value;
  input.focus();
  if (typeof start === 'number' && typeof end === 'number') {
    try { input.setSelectionRange(start, end); } catch { // Certains navigateurs limitent les champs de recherche.
    }
  }
}

function kv(value, path = '', depth = 0) {
  if (depth > 3) return '';
  if (Array.isArray(value)) {
    return value.map((v, i) => kv(v, `${path}${path ? '.' : ''}${i}`, depth + 1)).join('');
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([k, v]) => kv(v, `${path}${path ? '.' : ''}${k}`, depth + 1)).join('');
  }
  const text = value === null || value === undefined || value === '' ? '—' : String(value);
  return `<div class="rw"><div><b>${esc(path)}</b><div class="sm">${esc(text)}</div></div></div>`;
}

function detailSource(d, kind) {
  if (kind === 'configurations') return (d.configurations || []).map((x) => ({ ...x, kind: 'configuration' }));
  if (kind === 'markets') return Object.entries(d.par_marche || {}).map(([key, x]) => ({ ...x, marche: key }));
  if (kind === 'cells') return d.par_ligue_et_marche?.cells || [];
  if (kind === 'patterns') return (d.motifs || []).map((x) => ({ ...x, kind: 'motif' }));
  if (kind === 'compare') return d.comparaison || [];
  if (kind === 'matchs') return d.matchs || [];
  return d.items || [];
}

export function openLabDetail(ref) {
  const raw = String(ref || '');
  const sep = raw.indexOf(':');
  const kind = sep === -1 ? raw : raw.slice(0, sep);
  const key = sep === -1 ? '' : raw.slice(sep + 1);
  const source = detailSource(state.data.lv2 || {}, kind);
  const byKey = new Map(source.map((row, i) => [detailKey(kind, row, i), row]));
  // Les anciens réglages utilisaient un index numérique : on les garde lisibles.
  const index = Number.parseInt(key, 10);
  const item = byKey.get(key) ?? (/^\d+$/.test(key) ? source[index] : undefined);
  if (!item) return;
  const code = item.code || item.signature?.code || null;
  const title = `${LABELS[state.labVue] || 'Lab v2'} · ${item.home ? `${item.home} – ${item.away}` : code || item.marche || item.market || 'Détail'}`;
  openSheet(`<div class="r"><div class="mt" style="font-size:17px">${esc(title)}</div>
    <button type="button" class="ch" data-sheet-close="1">Fermer</button></div>
    <div class="sm" style="margin:6px 0 10px">Détail complet de l’élément sélectionné. Aucune valeur absente n’est inventée.</div>
    ${kv(item)}
    <div class="r" style="margin-top:12px">
      ${code ? `<button type="button" class="btn sc" data-lv2-code="${esc(code)}">Voir la configuration</button>
      <button type="button" class="btn sc" data-lv2-compare="${esc(code)}">Ajouter au comparateur</button>` : ''}
    </div>
    ${FOOT}`, { label: `Détail Lab v2 · ${title}` });
}

export function renderLabV2() {
  if (state.loading) return skeleton();
  return header() + (state.error ? errorState(state.error) : content() + FOOT);
}
