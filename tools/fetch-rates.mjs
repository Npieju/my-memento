// refresh data/usd_rates.json (USD base, open.er-api.com — free, no key), then run build.mjs
import fs from 'node:fs';
import path from 'node:path';
const r = await (await fetch('https://open.er-api.com/v6/latest/USD')).json();
if (r.result !== 'success') throw new Error('rate fetch failed');
fs.writeFileSync(path.resolve(import.meta.dirname, '../data/usd_rates.json'),
  JSON.stringify({ updated: r.time_last_update_unix, source: 'open.er-api.com', rates: r.rates }));
console.log('rates updated', r.time_last_update_utc);
