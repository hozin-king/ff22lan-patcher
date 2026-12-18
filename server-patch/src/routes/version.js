const express = require('express');
const https = require('https');
const router = express.Router();
const config = require('../../config/default');
// ver.php redirects the client to the LOGIN server (port 3001) next, so
// server_url below points there, not at this live server (3000).
const loginPort = config.ports.login;
const loginDomain = (config.domains && config.domains.login) || '';
const version = process.env.GAME_VERSION || config.version || '1.68.1';
const { getLocalIp } = require('../utils/address');

// Resource download tetap server asli (CDN Garena) bila online. Bila
// offline (tanpa data), klien dulu menggantung di "Membaca info game"
// menunggu manifest hot-update CDN yang tidak terjangkau. Probe CDN
// sekali per 30 detik dengan timeout pendek: terjangkau -> cdn_url
// asli persis seperti sebelumnya; tidak terjangkau -> cdn_url lokal
// yang menjawab manifest kosong seketika, lobby jalan dengan resource
// OBB yang sudah ada.
const CDN_ORIGINAL = 'https://dl.cdn.freefiremobile.com/live/ABHotUpdates/';
let cdnProbe = { at: 0, ok: null, pending: null };

function probeCdn() {
  const now = Date.now();
  if (cdnProbe.ok !== null && now - cdnProbe.at < 30000) {
    return Promise.resolve(cdnProbe.ok);
  }
  if (cdnProbe.pending) return cdnProbe.pending;
  cdnProbe.pending = new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      cdnProbe = { at: Date.now(), ok, pending: null };
      resolve(ok);
    };
    try {
      const req = https.request(CDN_ORIGINAL, { method: 'HEAD', timeout: 2500 }, (res) => {
        res.resume();
        finish(true); // server asli menjawab (status apa pun = online)
      });
      req.on('timeout', () => { req.destroy(); finish(false); });
      req.on('error', () => finish(false));
      req.end();
    } catch (e) {
      finish(false);
    }
  });
  return cdnProbe.pending;
}

function loginServerUrl(localIp) {
    if (!loginDomain) return 'http://' + localIp + ':' + loginPort + '/';
    const base = loginDomain.includes('://') ? loginDomain : 'https://' + loginDomain;
    return base.endsWith('/') ? base : base + '/';
}

router.get('/ver.php', async (req, res) => {
    const requestIp = req.headers['x-forwarded-for'] || req.ip;
    const lan = process.env.FF22_LAN === '1';
    const localIp = loginDomain ? '' : lan
        ? req.socket.localAddress.replace(/^::ffff:/, '')
        : await getLocalIp();
    const online = await probeCdn();
    const data = {
        "appstore_url": "https://play.google.com/store/apps/details?id=com.dts.freefireth",
        "billboard_msg": "",
        "cdn_url": online ? CDN_ORIGINAL : 'http://127.0.0.1:8080/live/cdn/',
        "client_ip": requestIp,
        "code": 0,
        "country_code": "BR",
        "force_to_restart_app": false,
        "gdpr_version": 2,
        "is_firewall_open": false,
        "is_review_server": false,
        "is_server_open": true,
        "maintenance_announcement": "",
        "maintenance_region": "",
        "remote_option_version": online
          ? "optionallocres:26|optionalclothres:282|optionalfullscreencgres:19|optionalludores:19|optionalmap1res:194|optionalmap2res:36|optionalmap4res:19|optionalmapres:17|optionalpetres:17|optionalrushb:38|optionalrushingpetsres:61|optionalvoiceres:147|optionalwerewolves:48"
          : "",
        "remote_version": version,
        "server_url": loginServerUrl(localIp)
    }
    res.json(data);
});

// Manifest hot-update lokal saat offline: kosong = tidak ada unduhan,
// klien lanjut ke lobby dengan resource yang sudah ada di OBB.
router.get('/cdn/*', (req, res) => {
    res.status(200).type('text/plain').send('');
});

module.exports = router;
module.exports.probeCdn = probeCdn;
module.exports.CDN_ORIGINAL = CDN_ORIGINAL;
