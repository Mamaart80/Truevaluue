/** Page dédiée, autonome : aucun CSS/JS externe, aucune dépendance à l'UI existante. */
export const PAGE_HTML = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Observatoire historique</title>
<style>
:root{color-scheme:dark}body{margin:0;background:#0e1116;color:#e8ecf1;font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
header{padding:24px 32px;border-bottom:1px solid #232a35;background:#141922}
h1{margin:0 0 4px;font-size:22px}h1 span{color:#f5a623}.sub{color:#8b96a8;font-size:13px}
main{max-width:1200px;margin:0 auto;padding:24px 32px 60px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:24px}
.card{background:#171d27;border:1px solid #232a35;border-radius:10px;padding:14px 16px}
.card b{display:block;font-size:26px;margin-top:4px}.card small{color:#8b96a8}
table{width:100%;border-collapse:collapse;background:#141922;border:1px solid #232a35;border-radius:10px;overflow:hidden}
th,td{padding:9px 12px;text-align:left;border-bottom:1px solid #232a35;font-size:13px}
th{color:#8b96a8;font-weight:600;background:#171d27;position:sticky;top:0}
tr:hover td{background:#1a212c}.num{text-align:right;font-variant-numeric:tabular-nums}
.badge{padding:2px 7px;border-radius:99px;background:#243043;color:#9fc6ff;font-size:11px}
.badge.ok{background:#1e3b2f;color:#8ee6b0}.badge.bad{background:#3b2626;color:#f0a5a5}
.controls{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px}
input,select{background:#171d27;color:#e8ecf1;border:1px solid #2b3442;border-radius:7px;padding:8px 10px}
button{background:#f5a623;color:#111;border:0;border-radius:7px;padding:8px 14px;font-weight:600;cursor:pointer}
.error{color:#f0a5a5;padding:12px 0}.muted{color:#8b96a8}
</style></head><body>
<header><h1>Observatoire <span>historique</span></h1>
<div class="sub">Données BetExplorer · même moteur de signatures et de métriques que l'Observatoire · lecture seule</div></header>
<main>
<div class="cards" id="cards"></div>
<div class="controls">
<input id="q" placeholder="Rechercher une équipe ou une ligue" size="42"/>
<select id="market"><option value="">Tous les marchés</option><option value="1x2">1X2</option><option value="btts">BTTS</option><option value="half-time">Mi-temps</option><option value="over-under-2-5">Over/Under 2,5</option></select>
<button id="load">Rafraîchir</button>
</div>
<div id="error" class="error"></div>
<table><thead><tr><th>Date</th><th>Ligue</th><th>Match</th><th>Score</th><th>Signature</th><th class="num">Marchés</th><th>Source</th></tr></thead><tbody id="rows"></tbody></table>
<p class="muted" id="more"></p>
</main>
<script>
const $=(id)=>document.getElementById(id);
const esc=(v)=>String(v??'').replace(/[&<>"']/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let all=[];
async function load(){
  $('error').textContent='';
  try{
    const [status,obs]=await Promise.all([
      fetch('api/status').then((r)=>r.json()),
      fetch('api/observations?limit=500').then((r)=>r.json()),
    ]);
    all=obs.items||[];
    const complete=status.complete?'terminée':'en cours';
    $('cards').innerHTML=[
      ['Observations',status.observations],['Collecte',complete],
      ['Progression',(status.cursor||0)+' / '+(status.total||'?')],
      ['Stockage',status.storage||'local'],
      ['Dernier lot',status.lastBatch?status.lastBatch.added+' ajoutés':'—'],
    ].map(([k,v])=>'<div class="card"><small>'+esc(k)+'</small><b>'+esc(v)+'</b></div>').join('');
    render();
  }catch(e){$('error').textContent='Chargement impossible: '+e.message;}
}
function render(){
  const q=$('q').value.trim().toLowerCase();
  const market=$('market').value;
  const rows=all.filter((o)=>{
    if(q&&!((o.home||'')+' '+(o.away||'')+' '+(o.league||'')).toLowerCase().includes(q))return false;
    if(market&&!(o.markets&&o.markets[market]&&o.markets[market].length))return false;
    return true;
  });
  $('rows').innerHTML=rows.slice(0,200).map((o)=>{
    const sig=o.signature||{};
    const s=o.results||{};
    return '<tr><td>'+esc(o.date)+'</td><td>'+esc(o.league)+'</td><td>'+esc(o.home)+' – '+esc(o.away)+'</td>'+
      '<td class="num">'+(Number.isFinite(s.homeScore)?esc(s.homeScore)+' : '+esc(s.awayScore):'—')+'</td>'+
      '<td><span class="badge '+(sig.complet?'ok':'bad')+'">'+esc(sig.code)+'</span></td>'+
      '<td class="num">'+Object.values(o.markets||{}).filter((m)=>m&&m.length).length+'</td>'+
      '<td>'+esc(o.source)+'</td></tr>';
  }).join('')||'<tr><td colspan="7" class="muted">Aucune observation</td></tr>';
  $('more').textContent=rows.length>200?rows.length-200+' lignes supplémentaires non affichées':all.length+' observations chargées';
}
$('load').onclick=load;$('q').oninput=render;$('market').onchange=render;
load();
</script></body></html>`;
