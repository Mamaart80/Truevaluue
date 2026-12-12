// Langue initiale du document : aligne <html lang> sur la préférence
// stockée (ou la détection navigateur) avant le rendu du module
// principal, pour éviter un flash de langue. Repli : lang="fr" du HTML.
(function () {
  try {
    var langs = ['en', 'fr', 'ru', 'es'];
    var pref = 'auto';
    try {
      pref = (JSON.parse(localStorage.getItem('tv_pref2') || '{}').lang) || 'auto';
    } catch { /* stockage illisible : détection seule */ }
    var supported = function (c) {
      var base = String(c || '').toLowerCase().split(/[-_]/)[0];
      return langs.indexOf(base) > -1 ? base : null;
    };
    var lang = pref !== 'auto' ? supported(pref) : null;
    if (!lang) {
      var list = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language];
      for (var i = 0; i < list.length; i++) {
        lang = supported(list[i]);
        if (lang) break;
      }
    }
    document.documentElement.lang = lang || 'fr';
  } catch { /* le HTML déclare déjà lang="fr" */ }
})();
