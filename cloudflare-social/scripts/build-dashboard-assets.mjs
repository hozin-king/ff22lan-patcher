// Bangun src/dashboard-assets.js dari dashboard-draft/public/*.
// Sumber kebenaran tetap berkas draf; jalankan ulang sesudah mengubahnya:
//   node scripts/build-dashboard-assets.mjs
// Satu-satunya penyesuaian: href/src relatif ./dashboard.* menjadi
// /status/dashboard.* karena halaman disajikan di /status (tanpa /).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

const html = read('dashboard-draft/public/index.html')
  .replaceAll('./dashboard.css', '/status/dashboard.css')
  .replaceAll('./dashboard.js', '/status/dashboard.js');
const css = read('dashboard-draft/public/dashboard.css');
const js = read('dashboard-draft/public/dashboard.js');

const out = `'use strict';

// DIBANGKITKAN oleh scripts/build-dashboard-assets.mjs dari
// dashboard-draft/public/* — jangan edit manual. Halaman /status
// disajikan Worker dari string ini (tanpa aset eksternal).
export const DASHBOARD_HTML = ${JSON.stringify(html)};
export const DASHBOARD_CSS = ${JSON.stringify(css)};
export const DASHBOARD_JS = ${JSON.stringify(js)};
`;
writeFileSync(join(root, 'src/dashboard-assets.js'), out);
console.log('src/dashboard-assets.js ditulis dari dashboard-draft/public/');
