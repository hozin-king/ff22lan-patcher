'use strict';

const express = require('express');
const {
  redeemAnyCode,
  redeemUnlockAllCode,
  redeemDiamond3Lv47Code,
  DIAMOND3LV47_CODE,
  listRedeemPlayers
} = require('../events');
const { logEvent, summary, battleText, conciseText, isImportant } = require('../utils/eventLog');

const router = express.Router();
router.use(express.json());
router.use(express.urlencoded({ extended: false }));

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderRedeemPage(req, res, defaultMode = 'vbadge') {
  const modeParam = String(req.query.mode || defaultMode || 'vbadge').toLowerCase();
  const isUnlockAll = modeParam === 'unlock_all' || modeParam === 'unlockall' || modeParam === 'all';
  const isDiamond = modeParam === 'diamond3lv47' || modeParam === 'diamond' || modeParam === 'rank_level';
  const prefillUid = escapeHtml(req.query.uid || req.query.account_id || '');
  const players = listRedeemPlayers();
  const optionsHtml = players
    .map((p) => {
      const tags = `${p.v_badge ? ' [V-BADGE]' : ''}${p.all_items_unlocked ? ' [ALL UNLOCKED]' : ''}${p.diamond3lv47_redeemed ? ' [DIAMOND III + LV.47]' : ''}`;
      const sel = prefillUid && String(p.uid) === String(prefillUid) ? ' selected' : '';
      return `<option value="${p.uid}"${sel}>${escapeHtml(p.nickname)} (UID: ${p.uid}, Lv.${p.level}, ${p.ranking_points || 1000} RP)${tags}</option>`;
    })
    .join('\n');

  const pillText = isDiamond
    ? 'DIAMOND III + LEVEL 47'
    : (isUnlockAll ? 'UNLOCK EVERYTHING EVENT' : 'V-BADGE CREATOR EVENT');
  const headingText = isDiamond
    ? 'Diamond 3 + Level 47 Portal'
    : (isUnlockAll ? 'Unlock Everything Portal' : 'Event Code Redeem Portal');
  const subText = isDiamond
    ? `Enter the local code ${DIAMOND3LV47_CODE} to raise this account to at least BR Diamond III (2900 ranking points) and Level 47. Idempotent: redeeming again changes nothing, and higher rank/level is never lowered.`
    : (isUnlockAll
      ? 'Enter your secret Unlock-All event code to unlock every outfit, bundle, emote, weapon skin, pet, character, skill slot, and Elite Pass!'
      : 'Enter your secret event code to unlock the Verified V-Badge or Unlock Everything (all outfits, emotes, weapons, characters & pets) on your account.');
  const rewardsHtml = isDiamond
    ? `<strong>Local code:</strong> <strong>${DIAMOND3LV47_CODE}</strong> = <strong>Diamond III</strong> (rank 17, 2900 RP) + <strong>Level 47</strong>. Works once as a floor; safe to redeem again.`
    : (isUnlockAll
      ? '<strong>Rewards:</strong> <strong>ALL Clothes &amp; Outfits</strong> + <strong>ALL Emotes &amp; Weapon Skins</strong> + <strong>ALL Characters &amp; Pets</strong> + <strong>Elite Pass</strong> + <strong>100,000 Diamonds &amp; Gold</strong>'
      : `<strong>Supported Events:</strong> <strong>V-Badge Event</strong> (Verified V-Badge + 500 Diamonds + LOL Emote), <strong>Unlock Everything Event</strong> (All Clothes, Emotes, Weapons, Characters &amp; Pets), or local code <strong>${DIAMOND3LV47_CODE}</strong> (Diamond III + Level 47)`);
  const postEndpoint = isDiamond
    ? '/events/diamond3lv47'
    : (isUnlockAll ? '/events/unlock-all' : '/events/redeem');

  res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
  <title>${escapeHtml(headingText)}</title>
  <style>
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body {
      margin: 0; min-height: 100vh; color: #f5f7fa;
      background: radial-gradient(circle at top, #281b3d 0%, #10141f 70%);
      display: flex; align-items: center; justify-content: center; padding: 16px;
    }
    .card {
      width: 100%; max-width: 460px; border-radius: 14px;
      background: rgba(20, 25, 38, 0.94); border: 1px solid #ffaa0055;
      box-shadow: 0 18px 40px rgba(0,0,0,0.55); padding: 22px;
    }
    .tabs { display: flex; gap: 8px; margin-bottom: 14px; }
    .tab {
      flex: 1; text-align: center; padding: 8px 10px; border-radius: 8px; font-size: 12px;
      font-weight: 700; text-decoration: none; color: #b7c2d6; background: #131a29; border: 1px solid #2e3b56;
    }
    .tab.active {
      background: linear-gradient(135deg, #ffb300, #ff6f00); color: #161006; border-color: transparent;
    }
    .badge-pill {
      display: inline-flex; align-items: center; gap: 8px;
      background: linear-gradient(135deg, #ffb300, #ff6f00);
      color: #161006; font-weight: 800; font-size: 12px;
      padding: 4px 12px; border-radius: 999px; letter-spacing: 0.6px;
    }
    h1 { margin: 12px 0 6px; font-size: 22px; color: #ffd54f; }
    p.sub { margin: 0 0 16px; font-size: 13px; color: #b7c2d6; line-height: 1.45; }
    label { display: block; font-size: 12px; font-weight: 700; color: #9db0ce; margin: 12px 0 6px; text-transform: uppercase; }
    input, select {
      width: 100%; padding: 11px 12px; border-radius: 8px;
      background: #0d111a; color: #fff; border: 1px solid #2e3b56; font-size: 14px;
    }
    input:focus, select:focus { outline: none; border-color: #ffb300; }
    button {
      width: 100%; margin-top: 18px; padding: 13px; border: 0; border-radius: 9px;
      background: linear-gradient(135deg, #ffb300, #ff7b00); color: #161006;
      font-weight: 800; font-size: 15px; letter-spacing: 0.5px; cursor: pointer;
    }
    button:active { transform: scale(0.99); }
    .msg {
      margin-top: 14px; padding: 11px 12px; border-radius: 8px; font-size: 13px;
      display: none; line-height: 1.4;
    }
    .msg.ok { display: block; background: #143524; border: 1px solid #2e9e62; color: #b6f5cf; }
    .msg.err { display: block; background: #3b171b; border: 1px solid #d1495b; color: #ffc7ce; }
    .rewards {
      margin-top: 14px; padding: 10px 12px; border-radius: 8px;
      background: #131a29; border: 1px solid #28344e; font-size: 12px; color: #cfd8e8;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="tabs">
      <a class="tab ${isUnlockAll || isDiamond ? '' : 'active'}" href="/events/redeem${prefillUid ? `?uid=${prefillUid}` : ''}">V-Badge Event</a>
      <a class="tab ${isUnlockAll ? 'active' : ''}" href="/events/unlock-all${prefillUid ? `?uid=${prefillUid}` : ''}">Unlock Everything</a>
      <a class="tab ${isDiamond ? 'active' : ''}" href="/events/diamond3lv47${prefillUid ? `?uid=${prefillUid}` : ''}">Diamond 3 + Lv.47</a>
    </div>
    <div class="badge-pill">${pillText}</div>
    <h1>${headingText}</h1>
    <p class="sub">${subText}</p>

    <div class="rewards">${rewardsHtml}</div>

    <form id="redeemForm">
      <label for="playerSelect">Select Player Profile</label>
      <select id="playerSelect">
        <option value="">-- Pick player or type UID/Nickname below --</option>
        ${optionsHtml}
      </select>

      <label for="playerInput">Or Enter Player UID / Nickname</label>
      <input id="playerInput" name="player" type="text" value="${prefillUid}" placeholder="e.g. 10000001 or Nickname" />

      <label for="codeInput">Secret Event Code</label>
      <input id="codeInput" name="code" type="text" placeholder="${isDiamond ? DIAMOND3LV47_CODE : (isUnlockAll ? 'Enter Unlock-All Code' : 'Enter Event Redeem Code')}" autocomplete="off" required />

      <button type="submit">${isDiamond ? 'REDEEM DIAMOND 3 + LEVEL 47' : (isUnlockAll ? 'REDEEM UNLOCK EVERYTHING' : 'REDEEM EVENT CODE')}</button>
    </form>

    <div id="statusBox" class="msg"></div>
  </div>
  <script>
    const sel = document.getElementById('playerSelect');
    const inp = document.getElementById('playerInput');
    const codeInp = document.getElementById('codeInput');
    const box = document.getElementById('statusBox');
    sel.addEventListener('change', () => { if (sel.value) inp.value = sel.value; });
    document.getElementById('redeemForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const player = (inp.value || sel.value || '').trim();
      const code = (codeInp.value || '').trim();
      box.className = 'msg';
      box.style.display = 'none';
      try {
        const resp = await fetch('${postEndpoint}', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ player, code })
        });
        const data = await resp.json();
        if (data.ok) {
          box.className = 'msg ok';
          if (data.event === 'diamond3lv47') {
            box.textContent = (data.changed ? 'Success! ' : 'Already applied. ') +
              data.nickname + ' (UID ' + data.uid + ') is now ' + data.rankName +
              ' (' + data.rankingPoints + ' RP), Level ' + data.level +
              '. Re-login to refresh rank/level in the lobby!';
          } else if (data.event === 'unlock_all') {
            box.textContent = 'Success! Everything (outfits, emotes, weapon skins, characters, pets, Elite Pass' +
              (data.bonusGems ? ' + ' + data.bonusGems + ' Diamonds' : '') +
              ') unlocked for ' + data.nickname + ' (UID ' + data.uid + '). Re-login or reopen Vault/Store to refresh!';
          } else {
            box.textContent = 'Success! V-Badge + ' + data.bonusGems + ' Diamonds unlocked for ' + data.nickname + ' (UID ' + data.uid + '). Re-open Profile or Lobby if badge icon needs refresh!';
          }
          box.style.display = 'block';
        } else {
          box.className = 'msg err';
          box.textContent = data.error || 'Redemption failed.';
          box.style.display = 'block';
        }
      } catch (err) {
        box.className = 'msg err';
        box.textContent = 'Network error: ' + err.message;
        box.style.display = 'block';
      }
    });
  </script>
</body>
</html>`);
}

router.get('/redeem', (req, res) => renderRedeemPage(req, res, 'vbadge'));
router.get('/unlock-all', (req, res) => renderRedeemPage(req, res, 'unlock_all'));
router.get('/diamond3lv47', (req, res) => renderRedeemPage(req, res, 'diamond3lv47'));

router.post('/redeem', async (req, res) => {
  const body = req.body || {};
  const playerKey = body.player || body.uid || body.account_id || body.nickname || '';
  const code = body.code || '';
  const eventType = body.event || body.mode || '';
  const result = await redeemAnyCode(playerKey, code, eventType);
  res.status(result.ok ? 200 : 400).json(result);
});

router.post('/unlock-all', async (req, res) => {
  const body = req.body || {};
  const playerKey = body.player || body.uid || body.account_id || body.nickname || '';
  const code = body.code || '';
  const result = await redeemAnyCode(playerKey, code, 'unlock_all');
  res.status(result.ok ? 200 : 400).json(result);
});


router.post('/diamond3lv47', async (req, res) => {
  const body = req.body || {};
  const playerKey = body.player || body.uid || body.account_id || body.nickname || '';
  const code = body.code || '';
  const result = await redeemDiamond3Lv47Code(playerKey, code);
  res.status(result.ok ? 200 : 400).json(result);
});





function isLocalReq(req) {
  const ip = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1' || /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

// SATU TEMPAT log (audit): viewer ini + unduhan ringkas
// /events/log.txt. Bawaan hanya kejadian penting (error/mic/player/
// battle/match/login), maks 100 baris, tanpa daftar death/result yang
// menduplikasi tabel. Filter: penting|semua|battle|mic-player|error.
// Hanya jaringan lokal; tidak ada unggahan otomatis ke internet.
router.get('/event-log', (req, res) => {
  if (!isLocalReq(req)) return res.status(403).send('Log hanya untuk jaringan lokal.');
  const s = summary(500);
  const b = s.battle || { total: 0, deaths: [], damage: [], spectate: [], likes: [], results: [], last: [] };
  const filter = ['semua', 'battle', 'mic-player', 'error'].includes(String(req.query.filter || ''))
    ? String(req.query.filter) : 'penting';
  const all = s.last.concat([]); // 100 terakhir; penting dari lastImportant
  let shown;
  if (filter === 'semua') shown = all;
  else if (filter === 'battle') shown = b.last;
  else if (filter === 'mic-player') shown = (s.lastImportant || []).filter((r) => r.category === 'mic' || r.category === 'player');
  else if (filter === 'error') shown = (s.lastImportant || []).filter((r) => /error|fail|gagal|crash|exception|timeout/i.test(r.event));
  else shown = s.lastImportant || all.filter(isImportant);
  const rows = shown.slice(-100).reverse().map((r) =>
    `<tr><td>${escapeHtml(r.t)}</td><td>${escapeHtml(r.category)}</td><td>${escapeHtml(r.event)}</td><td>${escapeHtml(JSON.stringify(r.detail || {}))}</td></tr>`).join('');
  const counts = Object.entries(s.counts).map(([k, v]) => `${escapeHtml(k)}=${v}`).join(' ');
  const tab = (f, label) => `<a href="/events/event-log?filter=${f}" style="color:#ffd54f${filter === f ? ';font-weight:bold;text-decoration:underline' : ''}">${label}</a>`;
  res.type('html').send(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" /><title>Log FF22LAN</title></head>
<body style="font-family:sans-serif;background:#111;color:#eee;padding:16px">
<h2>Log Kejadian FF22LAN (lokal)</h2>
<p><a href="/events/log.txt" style="display:inline-block;background:#ffd54f;color:#111;padding:12px 18px;border-radius:8px;font-weight:bold;text-decoration:none">Unduh log ringkas (.txt, kirim ke Stella)</a>
<button id="copyBtn" type="button" style="padding:12px 18px">Salin log ringkas</button></p>
<p>Total terbaca ${s.total} | penting ${s.importantTotal} | battle: death/kill ${b.deaths.length}, damage(total) ${b.damage.length}, spectate ${b.spectate.length}, like ${(b.likes || []).length}, result ${b.results.length} | rutin diredam ${s.suppressed || 0}.<br/>
Tanpa isi suara mic, kunci/token disensor. Damage = total settlement, bukan per-hit.</p>
<p>${tab('penting', 'Penting')} | ${tab('semua', 'Semua (100 terakhir)')} | ${tab('battle', 'Pertempuran')} | ${tab('mic-player', 'Mic/Player')} | ${tab('error', 'Error')} |
<a href="/events/battle-log.txt" style="color:#ffd54f">log pertempuran saja</a> |
<a href="/events/event-log.json" style="color:#ffd54f">JSON</a></p>
<p style="color:#bbb">${counts || 'belum ada kejadian'}</p>
<table border="1" cellspacing="0" cellpadding="4"><tr><th>Waktu</th><th>Kategori</th><th>Kejadian</th><th>Rincian</th></tr>${rows || '<tr><td colspan="4">belum ada kejadian pada filter ini</td></tr>'}</table>
<script>
document.getElementById('copyBtn').addEventListener('click', async () => {
  const btn = document.getElementById('copyBtn');
  try {
    const text = await (await fetch('/events/log.txt')).text();
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Tersalin, tempel ke Stella';
  } catch (e) { btn.textContent = 'Salin gagal, pakai unduh .txt'; }
});
</script>
</body></html>`);
});

// Unduhan ringkas satu berkas: error/mic/player/battle/match/login.
router.get('/log.txt', (req, res) => {
  if (!isLocalReq(req)) return res.status(403).send('Log hanya untuk jaringan lokal.');
  res.type('text/plain; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="ff22-log.txt"');
  res.send(conciseText());
});

router.get('/event-log.json', (req, res) => {
  if (!isLocalReq(req)) return res.status(403).json({ ok: false });
  res.json(summary(500));
});

router.get('/battle-log.txt', (req, res) => {
  if (!isLocalReq(req)) return res.status(403).send('Log hanya untuk jaringan lokal.');
  res.type('text/plain; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="ff22-battle-log.txt"');
  res.send(battleText());
});

// Kejadian yang tidak lewat server Node (mic on/off/join/leave/error,
// battle kill/death/damage/spectate/result) bisa dicatat lokal lewat
// sini. Hanya kategori/kejadian allowlist, tanpa isi suara, detail
// disensor eventLog.
router.post('/event-log', (req, res) => {
  if (!isLocalReq(req)) return res.status(403).json({ ok: false });
  const body = req.body || {};
  const ok = logEvent(String(body.category || ''), String(body.event || ''), body.detail || {});
  res.status(ok ? 200 : 400).json({ ok });
});

module.exports = router;
