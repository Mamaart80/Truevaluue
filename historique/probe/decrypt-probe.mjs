/* global console */
/** Vérifie le déchiffrement des endpoints proxy OddsPortal. */
import { getJson } from '../src/oddsportal-client.mjs';

const urls = [
  'https://www.oddsportal.com/proxy/ajax-event-data-shell/hnqjYTeK/0/',
  'https://www.oddsportal.com/proxy/ajax-event-sidebar-data/hnqjYTeK/0/',
  'https://www.oddsportal.com/proxy/ajax-event-nav/hnqjYTeK/0/',
];

for (const url of urls) {
  try {
    const { data } = await getJson(url);
    console.log(`\n=== ${url}`);
    console.log(JSON.stringify(data, null, 2).slice(0, 6000));
  } catch (error) {
    console.log(`\n=== ${url} -> ${error.message} ${error.body || ''}`);
  }
}
