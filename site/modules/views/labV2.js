import { state } from '../state.js';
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

function header() {
  const d = state.data.lv2 || {};
  return `<div class="r" style="margin-bottom:10px"><div class="mt" style="font-size:18px">Laboratoire v2</div>
    <button type="button" class="ch" data-tab="${esc(state.originTab || 'ec')}">← Retour</button></div>
  <div class="seg" style="margin-bottom:10px">${VUES.map(([v, label]) =>
    `<button type="button" class="ch${state.labVue === v ? ' on' : ''}" data-lv2="${v}">${label}</button>`
  ).join('')}</div>
  ${sourceBanner(state.data.sources?.sources)}
  <div class="sm" style="margin-bottom:10px">Version de configuration : <b>${esc(d.version || '—')}</b> · source unique : TheRundown.</div>`;
}

function general(d) {
  const src = d.source || {};
  const coverage = d.couverture || {};
  const total = Math.max(1, int(d.observations) || 0);
  return `<div class="cd"><div class="mt">Vue générale</div>
    <div class="gr" style="margin-top:8px">
      <div><span class="sm">Matchs collectés</span><b>${int(d.observations)}</b></div>
      <div><span class="sm">Signatures complètes</span><b>${int(d.signatures_completes)}</b></div>
      <div><span class="sm">Profils incohérents</span><b>${int(d.profils_incoherents)}</b></div>
      <div><span class="sm">Source (${esc(src.nom || 'therundown')})</span><b>${src.active ? 'active' : 'inactive'}</b></div>
      <div><span class="sm">Quota restant</span><b>${int(src.quota?.remaining)}</b></div>
      <div><span class="sm">Période</span><b style="font-size:13px">${esc(d.periode?.min || '—')} → ${esc(d.periode?.max || '—')}</b></div>
    </div>
    ${src.active ? '' : '<div class="bn warn" role="status">Clé API absente : ajoute THERUNDOWN_API_KEY dans .env puis relance la collecte (admin).</div>'}
  </div>
  <div class="cd"><div class="mt">Couverture par marché</div>
    ${bar('1X2', (coverage['1x2'] || 0) / total * 100, 'var(--ac)', int(coverage['1x2']))}
    ${bar('BTTS', (coverage.btts || 0) / total * 100, 'var(--ac)', int(coverage.btts))}
    ${bar('Mi-temps', (coverage['half-time'] || 0) / total * 100, 'var(--ac)', int(coverage['half-time']))}
    ${bar('O/U 2,5', (coverage['over-under-2-5'] || 0) / total * 100, 'var(--ac)', int(coverage['over-under-2-5']))}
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
    ${sel('market', [['all', 'Tous marchés'], ['1x2', '1X2'], ['btts', 'BTTS'], ['half-time', 'Mi-temps'], ['over-under-1-5', 'O/U 1,5'], ['over-under-2-5', 'O/U 2,5'], ['over-under-3-5', 'O/U 3,5']], f.market)}
    ${sel('minN', [[50, 'n ≥ 50'], [100, 'n ≥ 100'], [200, 'n ≥ 200']], f.minN)}
    <div class="sm" style="margin-top:6px">${int(d.configurations?.length)} configuration(s) · catalogue ${int(d.catalogue?.length)} / 72.</div></div>`;
}

function configurations(d) {
  const rows = d.configurations || [];
  return filters(d) + `<div class="cd"><div class="mt">Signatures observées</div>
    ${rows.length ? rows.map((s) => `<details style="margin-top:8px"><summary style="cursor:pointer"><b>${esc(s.code)}</b> · n=${int(s.n)} · ${esc(s.statut)}</summary>
      <div class="sm">Période ${esc(s.periode?.min || '—')} → ${esc(s.periode?.max || '—')} · favori confirmé ${int(s.favori_confirmations)} · taux ${pct(s.taux)} · IC [${f1(s.ic95?.[0])} ; ${f1(s.ic95?.[1])}]</div>
      <div class="sm">Drapeaux : ${Object.entries(s.flags || {}).filter(([, v]) => v !== null).map(([k, v]) => `${esc(k)}=${v ? 'oui' : 'non'}`).join(' · ') || '—'}</div>
      <button type="button" class="ch" data-lv2-compare="${esc(s.code)}" style="margin-top:6px">Ajouter au comparateur</button>
    </details>`).join('') : '<div class="empty">Aucune configuration pour ces filtres.</div>'}
  </div>`;
}

function performance(d) {
  const markets = d.par_marche || {};
  const cells = d.par_ligue_et_marche?.cells || [];
  const roi = d.roi_indicatif || {};
  return `<div class="bn warn" role="status">${esc(d.avertissement || '')}</div>
  <div class="cd"><div class="mt">Performance par marché</div>
    ${Object.entries(markets).map(([key, m]) => `<details style="margin-top:8px"${Object.keys(markets)[0] === key ? ' open' : ''}>
      <summary style="cursor:pointer"><b>${esc(key)}</b> · n=${int(m.n)} · ${esc(m.status)}</summary>
      <div class="sm">Favori ${esc(m.favorite || '—')} · taux ${pct(m.taux)} · IC [${f1(m.ic95?.[0])} ; ${f1(m.ic95?.[1])}] · Brier ${f1(m.brier)} · log-loss ${f1(m.logloss)} · taux de base ${pct(m.baseRate)}</div>
      <div class="sm">Calibration : ${(m.calibration || []).map((b) => `${esc(b.tranche)} ${pct(b.annoncePct)}→${pct(b.observePct)} (n=${int(b.n)})`).join(' · ') || '—'}</div>
    </details>`).join('') || '<div class="empty">Aucune donnée réglée.</div>'}
  </div>
  <div class="cd"><div class="mt">Marché × ligue</div>
    <div class="sm">Seuil minimal ${int(d.par_ligue_et_marche?.minLeagueN)} matchs · ${int(d.par_ligue_et_marche?.testsExplored)} test(s) · FDR appliquée.</div>
    ${cells.slice(0, 60).map((c) => `<div class="rw"><div><b>${esc(c.market)} · ${esc(c.league)}</b><div class="sm">n=${int(c.n)} · ${esc(c.status)} · taux ${pct(c.taux)} · q=${f1(c.qValue)}${c.significant ? ' · significatif' : ''}</div></div></div>`).join('') || '<div class="empty">Aucune cellule au-dessus du seuil.</div>'}
  </div>
  <div class="cd"><div class="mt">ROI indicatif</div><div class="sm">${int(roi.staked)} pari(s) simulé(s) · ${pct(roi.roiPct)} · ${esc(roi.avertissement || '')}</div></div>`;
}

function listView(title, items, keys) {
  return `<div class="cd"><div class="mt">${esc(title)}</div>
    ${items.length ? items.slice(0, 50).map((i) => `<div class="rw"><div><b>${esc(i.home || '—')} – ${esc(i.away || '—')}</b>
      <div class="sm">${esc(i.league || '')} · ${esc(String(i.date || '').slice(0, 10))} · ${keys.map((k) => `${esc(k)} ${int(i[k])}`).join(' · ')}</div></div></div>`).join('') : '<div class="empty">Aucun élément.</div>'}
  </div>`;
}

function movements(d) {
  return `<div class="cd"><div class="mt">Mouvements ouverture → clôture</div>
    ${(d.items || []).length ? d.items.slice(0, 50).map((i) => `<div class="rw"><div><b>${esc(i.home || '—')} – ${esc(i.away || '—')}</b>
      <div class="sm">${esc(i.market)} · ${esc(i.side)} · ${esc(i.state)} · ${pct(i.openPct)} → ${pct(i.closePct)} (${f1(i.deltaPp)} pts, ${int(i.snapshots)} snapshots)</div></div></div>`).join('') : '<div class="empty">Au moins deux snapshots sont nécessaires par match.</div>'}
  </div>`;
}

function patterns(d) {
  return `<div class="bn warn" role="status">${esc(d.avertissement || '')} · ${int(d.testsExplored)} test(s) exploré(s).</div>
  <div class="cd"><div class="mt">Motifs candidats</div>
    ${(d.motifs || []).length ? d.motifs.map((m) => `<div class="rw"><div><b>${esc(m.code)}</b><div class="sm">n=${int(m.n)} · taux ${pct(m.taux)} · p=${f1(m.p)} · q=${f1(m.qValue)}${m.significant ? ' · significatif' : ''}</div></div></div>`).join('') : '<div class="empty">Aucun motif avec un échantillon suffisant.</div>'}
  </div>`;
}

function compare(d) {
  const codes = state.labCompare || [];
  return `<div class="cd"><div class="mt">Comparateur</div><div class="sm">Sélection : ${codes.length ? codes.map((c) => esc(c)).join(' · ') : 'aucune'}</div>
    ${(d.comparaison || []).map((c) => `<div class="rw"><div><b>${esc(c.code)}</b><div class="sm">n=${int(c.n)} · favori ${esc(c.favori || '—')} · taux ${pct(c.taux_confirmation)}</div></div></div>`).join('') || '<div class="empty">Ajoutez des configurations depuis l’onglet Configurations.</div>'}
  </div>`;
}

export function renderLabV2() {
  if (state.loading) return skeleton();
  if (state.error) return errorState(state.error);
  const d = state.data.lv2;
  if (!d) return errorState('Laboratoire v2 indisponible.');
  const content = {
    general: () => general(d),
    configurations: () => configurations(d),
    performance: () => performance(d),
    convergences: () => listView('Convergences (accord entre bookmakers)', d.items || [], ['convergences', 'neutrals', 'contradictions']),
    contradictions: () => listView('Contradictions', d.items || [], ['contradictions', 'profil_incoherent']),
    movements: () => movements(d),
    patterns: () => patterns(d),
    compare: () => compare(d),
  }[state.labVue] || general;
  return header() + content() + FOOT;
}
