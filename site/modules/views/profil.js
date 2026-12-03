import { state, saveProfile, applyTheme } from '../state.js';
import { esc } from '../ui/format.js';
import { toast } from '../ui/toast.js';
import { closeSheet } from '../ui/sheet.js';
import { saveFollows, saveMatchFollows } from '../state.js';
import { LANGS, detectLang } from '../i18n.js';

const DOCS = {
  cgu: ['Conditions générales d’utilisation', [['Objet', 'Truevalue est un outil d’analyse statistique des écarts entre plusieurs sources de probabilités.'], ['Accès', 'Réservé aux personnes majeures (18 ans et plus).'], ['Nature des informations', 'Les signaux ne constituent ni un conseil ni une promesse de gain.'], ['Responsabilité', 'Chaque utilisateur reste responsable de ses décisions.']]],
  conf: ['Politique de confidentialité', [['Données collectées', 'Identifiant Telegram, préférences, suivis et réglages d’alertes.'], ['Finalités', 'Fournir le service, envoyer les alertes demandées, améliorer l’outil.'], ['Conservation', 'Les données sont conservées tant que le compte existe.'], ['Vos droits', 'Accès, rectification, export et suppression depuis l’onglet Profil.']]],
  legal: ['Mentions légales', [['Éditeur', 'À compléter.'], ['Hébergeur', 'À compléter.'], ['Contact', 'Voir la rubrique Aide.']]],
  resp: ['Jeu responsable', [['Rappel', 'Les paris comportent des risques. Ne misez que ce que vous pouvez vous permettre de perdre.'], ['Limites', 'Fixez-vous des limites de temps et d’argent.'], ['Aide', 'Les ressources et numéros d’aide officiels seront indiqués ici.']]],
  about: ['À propos', [['Truevalue', 'Outil d’analyse statistique des écarts entre sources de probabilités.'], ['Sources', 'Scores : ESPN, à défaut la source de données de l’Observatoire.']]],
};

export function docSheet(k) {
  if (k === 'del') {
    return `<h2 style="margin:0 0 6px">Supprimer mes données ?</h2><p class="mu">Vos suivis, réglages et alertes seront supprimés de cet appareil. Cette action est irréversible.</p><button type="button" class="cta" style="background:var(--dn)" data-pa="delok">Supprimer définitivement</button><button type="button" class="cta s" data-a="cl">Annuler</button>`;
  }
  const d = DOCS[k];
  if (!d) return '<h2>Document introuvable</h2>';
  return `<h2 style="margin:0 0 4px">${esc(d[0])}</h2><p class="sm" style="margin:0 0 6px">Texte provisoire, à remplacer par le texte juridique validé.</p>${d[1].map((x) => `<div class="row" style="display:block"><b>${esc(x[0])}</b><div class="sm">${esc(x[1])}</div></div>`).join('')}`;
}

export function deleteAll() {
  state.fw = [];
  state.mf = [];
  saveFollows();
  saveMatchFollows();
  state.pf = { theme: 'auto', al: true, cap: 10, quiet: false };
  saveProfile();
  applyTheme();
  closeSheet();
  toast('Compte et données supprimés.');
}

export function renderProfil() {
  const P = state.pf;
  const nr = (a, t, sub, r) => `<button type="button" class="row" data-pa="${a}"><span class="grow"><b>${t}</b>${sub ? `<span class="mu">${sub}</span>` : ''}</span><span class="mu">${r || '›'}</span></button>`;
  const dr = (k, t) => `<button type="button" class="row" data-doc="${k}"><span class="grow"><b>${t}</b></span><span class="mu">›</span></button>`;
  return `<div class="card" style="display:flex;gap:14px;align-items:center"><span class="av" style="background:var(--ac);width:56px;height:56px;font-size:22px">${state.isTelegram ? 'T' : 'U'}</span><span class="grow"><b style="font-size:18px">${state.isTelegram ? 'Utilisateur Telegram' : 'Mode navigateur'}</b><span class="mu">${state.isTelegram ? 'Compte lié à Telegram' : 'Ouvrez l’app depuis Telegram pour lier votre compte'} · 18+</span></span></div>
  <div class="card"><div class="ct"><b>Préférences</b></div><div class="seg">${[['auto', 'Auto'], ['light', 'Clair'], ['dark', 'Sombre']].map((x) => `<button type="button" data-pft="${x[0]}" class="${P.theme === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div><div class="mu" style="margin-top:8px">Langue</div><div class="chips" style="margin:8px 0 4px">${[['auto', `Auto (${detectLang().toUpperCase()})`], ...LANGS.map(([code]) => [code, code.toUpperCase()])].map(([code, label]) => `<button type="button" data-lang="${code}" class="${state.pf.lang === code ? 'on' : ''}">${label}</button>`).join('')}</div><p class="mu" style="margin:0 0 6px">Langue détectée : ${detectLang().toUpperCase()} · Telegram ou navigateur</p>${nr('tz', 'Fuseau horaire', 'Détecté automatiquement', 'Auto ›')}</div>
  <div class="card"><div class="ct"><b>Notifications</b></div><button type="button" class="tg" style="width:100%" data-pf="al"><span>Alertes Telegram</span><span class="sw ${P.al ? 'on' : ''}"></span></button><button type="button" class="tg" style="width:100%" data-pf="quiet"><span>Heures calmes <span class="mu">22 h – 8 h</span></span><span class="sw ${P.quiet ? 'on' : ''}"></span></button><div class="chips" style="margin-top:6px"><span class="mu" style="align-self:center">Plafond par jour :</span>${[5, 10].map((x) => `<button type="button" data-pfc="${x}" class="${P.cap === x ? 'on' : ''}">${x}</button>`).join('')}</div></div>
  <div class="card"><div class="ct"><b>Mes suivis</b></div>${nr('mf', 'Matchs suivis', '', state.mf.length)}${nr('fw', 'Suivis de l’Observatoire', '', state.fw.length)}</div>
  <div class="card"><div class="ct"><b>Informations légales</b></div>${dr('cgu', 'Conditions générales d’utilisation')}${dr('conf', 'Politique de confidentialité')}${dr('legal', 'Mentions légales')}${dr('resp', 'Jeu responsable')}</div>
  <div class="card"><div class="ct"><b>Aide</b></div>${nr('gloss', 'Glossaire')}${nr('support', 'Contacter le support')}${dr('about', 'À propos')}</div>
  <div class="card"><div class="ct"><b>Mes données</b></div>${nr('exp', 'Exporter mes données')}<button type="button" class="row" data-pa="del"><span class="grow"><b style="color:var(--dn)">Supprimer mes données</b></span></button></div>`;
}
