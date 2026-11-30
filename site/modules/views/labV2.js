import { state } from '../state.js';
import { openSheet } from '../ui/sheet.js';
import { esc, f1, pct, int, bar, sourceBanner, FOOT, skeleton, errorState } from '../ui/format.js';

const VUES = [
  ['general', 'Général'],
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
    `<button type="button" class="ch${state.labVue === v ? ' on' : ''}" data-lv2="${v}">${label}</button>`
  ).join('')}</div>
  ${sourceBanner(state.data.sources?.sources)}
  <div class="sm" style="margin-bottom:10px">Version : <b>${esc(d.version || '—')}</b> · source unique : Flashscore.
    <button type="button" class="ch" data-lv2="general" style="margin-left:6px">Tableau de bord</button></div>`;
}

function quickCard(label, value, vue, hint) {
  return `<button type="button" class="lv2-card" data-lv2="${vue}">
    <span class="sm">${esc(label)}</span><b>${esc(value)}</b><span class="sm">${esc(hint)} →</span>
  </button>`;
}

function general(d) {
  const src = d.source || {};
  const coverage = d.couverture || {};
  const total = Math.max(1, int(d.observations) || 0);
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

function filters(d) {
  const f = state.labFiltres;
  const sel = (name, values, current) =>
    `<label class="sm" style="display:inline-block;margin-right:8px">${name}
      <select data-lab-filter="${name}" style="font:inherit;color:inherit;background:var(--bg);border:.5px solid var(--bd);border-radius:10px;padding:4px">
        ${values.map(([v, l]) => `<option value="${esc(v)}"${String(current) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('')}
      </select></label>`;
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

function withPage(rows, kind) {
  const visible = state.labShowAll ? rows : rows.slice(0, PAGE_SIZE);
  const more = rows.length > PAGE_SIZE
    ? `<button type="button" class="btn sc" data-lv2-more>${state.labShowAll ? 'Afficher moins' : `Afficher les ${int(rows.length - PAGE_SIZE)} autres`}</button>`
    : '';
  return { visible, more, kind };
}

function detailButton(kind, index, label = 'Détail') {
  return `<button type="button" class="ch" data-lv2-detail="${kind}:${index}">${label}</button>`;
}

function rowActions(kind, index, code) {
  return `<div class="r" style="margin-top:6px">${detailButton(kind, index)}
    ${code ? `<button type="button" class="ch" data-lv2-compare="${esc(code)}">Comparer</button>` : ''}</div>`;
}

function configurations(d) {
  const rows = (d.configurations || []).filter(matchQuery);
  const page = withPage(rows, 'configurations');
  return filters(d) + `<div class="cd"><div class="mt">Signatures observées</div>
    <div>${page.visible.length ? page.visible.map((s, i) => `<div class="rw" style="display:block">
      <div class="r"><b>${esc(s.code)}</b><span class="tag ${s.statut === 'exploitable' ? 'ok' : 'wa'}">${esc(s.statut)}</span></div>
      <div class="sm">n=${int(s.n)} · ${esc(s.complete ? 'complète' : 'partielle')} · ${esc(s.periode?.min || '—')} → ${esc(s.periode?.max || '—')} · favori confirmé ${int(s.favori_confirmations)} · taux ${pct(s.taux)} · IC [${f1(s.ic95?.[0])} ; ${f1(s.ic95?.[1])}]</div>
      <div class="sm">Drapeaux : ${Object.entries(s.flags || {}).filter(([, v]) => v !== null).map(([k, v]) => `${esc(k)}=${v ? 'oui' : 'non'}`).join(' · ') || '—'}</div>
      ${rowActions('configurations', i, s.code)}
    </div>`).join('') : '<div class="empty">Aucune configuration pour ces filtres.</div>'}
    ${page.more}</div>
  </div>`;
}

function performance(d) {
  const warning = d.avertissement ? `<div class="bn warn" role="status">${esc(d.avertissement)}</div>` : '';
  const markets = Object.entries(d.par_marche || {}).filter(([, m]) => matchQuery({ market: m.marche || '', ...m }));
  const cells = (d.par_ligue_et_marche?.cells || []).filter(matchQuery);
  const roi = d.roi_indicatif || {};
  return warning + `<div class="cd"><div class="mt">Performance par marché</div>
    <div>${markets.length ? markets.map(([key, m], i) => `<div class="rw" style="display:block">
      <div class="r"><b>${esc(key)}</b><span class="tag ${m.status === 'exploitable' ? 'ok' : 'wa'}">${esc(m.status)}</span></div>
      <div class="sm">n=${int(m.n)} · favori ${esc(m.favorite || '—')} · taux ${pct(m.taux)} · IC [${f1(m.ic95?.[0])} ; ${f1(m.ic95?.[1])}] · Brier ${f1(m.brier)} · log-loss ${f1(m.logloss)} · base ${pct(m.baseRate)}</div>
      <div class="sm">Calibration : ${(m.calibration || []).map((b) => `${esc(b.tranche)} ${pct(b.annoncePct)}→${pct(b.observePct)} (n=${int(b.n)})`).join(' · ') || '—'}</div>
      ${rowActions('markets', i)}
      <button type="button" class="ch" data-lv2-market="${esc(key)}" data-lv2-view="configurations">Voir les configurations</button>
    </div>`).join('') : '<div class="empty">Aucune donnée réglée.</div>'}</div>
  </div>
  <div class="cd"><div class="mt">Marché × ligue</div>
    <div class="sm">Seuil minimal ${int(d.par_ligue_et_marche?.minLeagueN)} matchs · ${int(d.par_ligue_et_marche?.testsExplored)} test(s) · FDR appliquée.</div>
    ${cells.slice(0, 40).map((c, i) => `<div class="rw" style="display:block"><div><b>${esc(c.market)} · ${esc(c.league)}</b>
      <div class="sm">n=${int(c.n)} · ${esc(c.status)} · taux ${pct(c.taux)} · q=${f1(c.qValue)}${c.significant ? ' · significatif' : ''}</div></div>
      ${detailButton('cells', i)}</div>`).join('') || '<div class="empty">Aucune cellule au-dessus du seuil.</div>'}
  </div>
  <div class="cd"><div class="mt">ROI indicatif</div><div class="sm">${int(roi.staked)} pari(s) simulé(s) · ${pct(roi.roiPct)} · ${esc(roi.avertissement || '')}</div></div>`;
}

function listView(title, items, keys, kind) {
  const rows = items.filter(matchQuery);
  const page = withPage(rows, kind);
  return `<div class="cd"><div class="mt">${esc(title)}</div>
    <div>${page.visible.length ? page.visible.map((i, idx) => `<div class="rw" style="display:block">
      <div class="r"><b>${esc(i.home || '—')} – ${esc(i.away || '—')}</b>${detailButton(kind, idx)}</div>
      <div class="sm">${esc(i.league || '')} · ${esc(String(i.date || '').slice(0, 10))} · ${keys.map((k) => `${esc(k)} ${int(i[k])}`).join(' · ')}</div>
      ${rowActions(kind, idx, i.code)}
    </div>`).join('') : '<div class="empty">Aucun élément pour cette recherche.</div>'}
    ${page.more}</div>
  </div>`;
}

function movements(d) {
  const rows = (d.items || []).filter(matchQuery);
  const page = withPage(rows, 'movements');
  return `<div class="cd"><div class="mt">Mouvements ouverture → clôture</div>
    <div>${page.visible.length ? page.visible.map((i, idx) => `<div class="rw" style="display:block">
      <div class="r"><b>${esc(i.home || '—')} – ${esc(i.away || '—')}</b>${detailButton('movements', idx)}</div>
      <div class="sm">${esc(labelOf(i.market))} · ${esc(i.side)} · ${esc(i.state)} · ${pct(i.openPct)} → ${pct(i.closePct)} (${f1(i.deltaPp)} pts, ${int(i.snapshots)} snapshots)</div>
      ${rowActions('movements', idx, i.code)}
    </div>`).join('') : '<div class="empty">Au moins deux snapshots sont nécessaires par match.</div>'}
    ${page.more}</div>
  </div>`;
}

function patterns(d) {
  const rows = (d.motifs || []).filter(matchQuery);
  const warning = d.avertissement ? `<div class="bn warn" role="status">${esc(d.avertissement)} · ${int(d.testsExplored)} test(s) exploré(s).</div>` : '';
  return warning + `<div class="cd"><div class="mt">Motifs candidats</div>
    <div>${rows.length ? rows.map((m, i) => `<div class="rw" style="display:block">
      <div class="r"><b>${esc(m.code)}</b><span class="tag ${m.significant ? 'ok' : 'wa'}">${m.significant ? 'significatif' : 'à confirmer'}</span></div>
      <div class="sm">n=${int(m.n)} · réussites ${int(m.hits)} · taux ${pct(m.taux)} · p=${f1(m.p)} · q=${f1(m.qValue)}</div>
      ${rowActions('patterns', i, m.code)}
      <button type="button" class="ch" data-lv2-code="${esc(m.code)}">Voir la configuration</button>
    </div>`).join('') : '<div class="empty">Aucun motif avec un échantillon suffisant.</div>'}</div>
  </div>`;
}

function compare(d) {
  const codes = state.labCompare || [];
  const rows = (d.comparaison || []).filter(matchQuery);
  return `<div class="cd"><div class="mt">Comparateur</div>
    <div class="sm">Sélection : ${codes.length ? codes.map((c) => `<button type="button" class="lv2-chip" data-lv2-remove="${esc(c)}">${esc(c)} ✕</button>`).join(' ') : 'aucune'}</div>
    <div id="lv2-list" style="margin-top:8px">${rows.length ? rows.map((c, i) => `<div class="rw" style="display:block">
      <div class="r"><b>${esc(c.code)}</b>${detailButton('compare', i)}</div>
      <div class="sm">n=${int(c.n)} · favori ${esc(c.favori || '—')} · taux ${pct(c.taux_confirmation)}</div>
      ${rowActions('compare', i, c.code)}
      <button type="button" class="ch" data-lv2-code="${esc(c.code)}">Voir la configuration</button>
    </div>`).join('') : '<div class="empty">Ajoutez des configurations depuis l’onglet Configurations ou une fiche détail.</div>'}</div>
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
  if (target && state.data.lv2) target.innerHTML = contentFor(state.data.lv2);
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
  if (kind === 'markets') return Object.entries(d.par_marche || {}).map(([key, x]) => ({ marché: key, ...x }));
  if (kind === 'cells') return d.par_ligue_et_marche?.cells || [];
  if (kind === 'patterns') return (d.motifs || []).map((x) => ({ ...x, kind: 'motif' }));
  if (kind === 'compare') return d.comparaison || [];
  return d.items || [];
}

export function openLabDetail(ref) {
  const [kind, rawIndex] = String(ref || '').split(':');
  const index = Number.parseInt(rawIndex, 10);
  const d = state.data.lv2 || {};
  const item = detailSource(d, kind)[index];
  if (!item) return;
  const code = item.code || item.signature?.code || null;
  const title = `${LABELS[state.labVue] || 'Lab v2'} · ${item.home ? `${item.home} – ${item.away}` : code || item.marché || 'Détail'}`;
  openSheet(`<div class="r"><div class="mt" style="font-size:17px">${esc(title)}</div>
    <button type="button" class="ch" data-sheet-close="1">Fermer</button></div>
    <div class="sm" style="margin:6px 0 10px">Détail complet de l’élément sélectionné. Aucune valeur absente n’est inventée.</div>
    ${kv(item)}
    <div class="r" style="margin-top:12px">
      ${code ? `<button type="button" class="btn sc" data-lv2-code="${esc(code)}">Voir la configuration</button>
      <button type="button" class="btn sc" data-lv2-compare="${esc(code)}">Ajouter au comparateur</button>` : ''}
    </div>
    ${FOOT}`);
}

export function renderLabV2() {
  if (state.loading) return skeleton();
  if (state.error) return errorState(state.error);
  return header() + content() + FOOT;
}
