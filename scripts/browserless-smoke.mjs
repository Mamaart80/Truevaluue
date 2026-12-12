// Exemple minimal : ouvre une page publique dans le navigateur distant Browserless.
// Usage : BROWSERLESS_TOKEN=… npm run browserless:smoke
// (le jeton peut aussi être placé dans .env, fichier gitignoré).
/* global console */

import { connectRemoteBrowser } from './lib/browserless.mjs';

const browser = await connectRemoteBrowser();
try {
  // Contexte par défaut du navigateur distant : il porte les réglages de session.
  const context = browser.contexts()[0] || (await browser.newContext());
  const page = await context.newPage();
  await page.goto('https://example.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  console.log(`Titre de la page : ${await page.title()}`);
  console.log('URL demandée : https://example.com/');
} finally {
  await browser.close();
}
