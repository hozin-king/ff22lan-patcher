/**
 * GetLoginData  (LoginReq -> proto.LoginRes)  [Bearer auth]
 *
 * Ported verbatim from login.js (handleGetLoginData).
 *
 * Returns the full account snapshot the client needs to enter the lobby.
 * Resolved 1.70 response type: proto.LoginRes (the message in ServiceMessage-
 * TypeHTTP carrying account_id/nickname/level/region/clan_id/coins/gems/
 * notification_channel/rank_info/elite_pass_basic_info — see
 * protocol/protos/proto.proto:12169). (reference: get_login_data @ htpp.py:2295,
 * AccountResponseEncoder.)
 */

'use strict';

const config = require('../../config/default');
const { getLocalIp } = require('../utils/address');
const gate = require('./_authGate');
const { requireAccount, nowSecs, serverUrl, DEFAULT_REGION, effectiveAccountType, effectiveRole } = require('./_shared');
const { ensureAccountRankSeason, normalizeAccountRank } = require('../db/rank');
const { ensureProgressiveLevel } = require('../db/level');
const { ensureEventState, autoRedeemAll } = require('../events');
const playerDb = require('../db/player');

async function handleGetLoginData(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {}; // router already guards, but stay defensive.

  // Compatibility mode: do not reject GetLoginData because an older client
  // presents a different signature_md5. A signature allow-list would otherwise
  // turn a valid login into the client's generic network error.
  const banned = await gate.checkBan(account.open_id, account);
  if (banned) return gate.reject(ctx, banned, account.uid);

  const region = account.region || DEFAULT_REGION;

  // Realtime endpoints the client connects to after login (LoginRes carries them).
  const p = (config.protocol) || {};
  const d = (config.domains) || {};
  const publicHost = p.publicHost || process.env.SERVER_PUBLIC_HOST || process.env.PUBLIC_IP || '';
  const localIp = process.env.FF22_EMBEDDED === '1'
    ? String(ctx.req.socket?.localAddress || '').replace(/^::ffff:/, '')
    : await getLocalIp();
  // Fallback host when no public host is configured: the detected LAN IP, else the
  // request host, else localhost (local dev).
  const fallbackHost =
    localIp ||
    ((ctx.req.headers.host || '').split(':')[0]) ||
    '127.0.0.1';
  // Prefer the configured PUBLIC host so we never hand the client the container's
  // internal IP (e.g. 10.0.0.x behind the edge):
  //   TCP_PUBLIC_HOST   -> notification channel (the TCP gateway)
  //   MATCH_PUBLIC_HOST -> realtime UDP match server (+ its ping probe)
  const tcpHost = d.tcp || publicHost || fallbackHost;
  // Embedded (ponsel host): alamat lokal socket yang benar-benar dicapai
  // klien adalah host match yang pasti terjangkau. Ini mengalahkan pin
  // 127.0.0.1 dari MATCH_PUBLIC_HOST/SERVER_PUBLIC_HOST di .env, yang
  // untuk guest LAN menunjuk ke ponsel guest sendiri (salah). Host lokal
  // yang masuk lewat 127.0.0.1 tetap mendapat 127.0.0.1 dari socket-nya.
  const embeddedSocketHost = process.env.FF22_EMBEDDED === '1'
    ? String((ctx.req && ctx.req.socket && ctx.req.socket.localAddress) || '')
      .replace(/^::ffff:/, '')
    : '';
  const matchHost = (embeddedSocketHost
      && embeddedSocketHost !== '0.0.0.0' && embeddedSocketHost !== '::')
    ? embeddedSocketHost
    : (d.match || publicHost || fallbackHost);
  const gameServerIp = `${matchHost}:${p.gameServerPort || '10100'}`;
  const nodePingAddress = process.env.FF22_EMBEDDED === '1' ? matchHost : gameServerIp;
  // Chat + notification must follow the SAME embedded-socket rule as the
  // match host. They used to keep the 127.0.0.1 pin from
  // SERVER_PUBLIC_HOST/MATCH_PUBLIC_HOST in the embedded .env, so a LAN
  // guest was told chat_addr=127.0.0.1:10200 — its OWN phone — and global
  // chat (incl. the Rekrut tab) stayed empty unless the guest proxy
  // happened to forward that port. The socket local address is the host
  // address the client demonstrably reached; the host phone itself still
  // gets 127.0.0.1 from its own socket. Non-embedded deployments keep the
  // configured public/tcp host exactly as before.
  const realtimeHost = (embeddedSocketHost
      && embeddedSocketHost !== '0.0.0.0' && embeddedSocketHost !== '::')
    ? embeddedSocketHost
    : tcpHost;
  const chatAddr = `${realtimeHost}:${p.chatPort || '10200'}`;
  // TCP gateway the client opens for server push — single-sourced from ports.tcp.
  const notificationChannel = `${realtimeHost}:${(config.ports && config.ports.tcp) || p.notificationPort || '10300'}`;

  if (process.env.FF22_AUTO_REDEEM === '1' && (!account.v_badge || !account.all_items_unlocked)) {
    try {
      await autoRedeemAll(account.uid);
      const fresh = playerDb.getById(account.uid);
      if (fresh) Object.assign(account, fresh);
    } catch (e) { ctx.logger.warn(`[login] auto redeem failed: ${e.message}`); }
  }
  const wasLvMigrated = !!account.level_migrated;
  ensureProgressiveLevel(account);
  const seasonCheck = ensureAccountRankSeason(account);
  const evState = ensureEventState(account);
  if ((!wasLvMigrated || seasonCheck.changed || (evState && evState.changed)) && typeof ctx.savePlayer === 'function') {
    await ctx.savePlayer();
  }
  const nr = normalizeAccountRank(account);
  ctx.logger.info(`[login] GetLoginData uid=${account.uid} region="${region}" game=${gameServerIp} chat=${chatAddr} noti=${notificationChannel} lv=${account.level}(exp=${account.exp}) vbadge=${!!account.v_badge} season=${seasonCheck.season.seasonName} rank=${nr.rank}(${nr.points})`);

  return {
    account_id: account.uid,
    account_type: effectiveAccountType(account),
    region: region,
    nickname: account.nickname || 'Player',
    create_at: account.created_at ? Math.floor(account.created_at / 1000) : nowSecs(),
    level: account.level || 1,
    exp: account.exp || 0,
    chat_server: 1,
    coins: account.coins || 0,
    gems: account.gems || 0,
    notification_channel: notificationChannel,
    voice_server: 1,
    voice_type: 1,
    event_log_url: serverUrl(ctx) + '/',
    region_id_mapping: [
      { id: 1, region: 'BR' },
      { id: 2, region: 'LATAM' },
      { id: 3, region: 'NA' },
      { id: 4, region: 'RU' },
      { id: 5, region: 'ME' },
      { id: 6, region: 'EU' },
      { id: 7, region: 'CN' },
      { id: 8, region: 'IND' },
      { id: 9, region: 'BD' },
      { id: 10, region: 'PK' },
      { id: 11, region: 'TH' },
      { id: 12, region: 'ID' },
      { id: 13, region: 'MY' },
      { id: 14, region: 'SG' },
      { id: 15, region: 'PH' },
      { id: 16, region: 'TW' }
    ],
    clan_id: (account.clan && account.clan.id) || 0,
    server_time: nowSecs(),
    noti_region: region,
    role: effectiveRole(account),
    is_emulator: false,
    // queue gate: ProcessLastLoginRes treats a non-zero need_waiting_secs as
    // "in login queue" -> shows a queue popup and re-requests login every 5s.
    // Both MUST be 0 to enter the lobby.
    queue_position: 0,
    need_waiting_secs: 0,
    has_elite_pass: true,
    badge_id: account.ep_badge_id || 1001000021,
    badge_cnt: account.ep_badge_count || 100,
    chat_addr: chatAddr,
    // Unity pings the node IP. Matchmaking supplies the actual match host and port.
    game_server_node_manager: [
      { region, node_name: 'node1', server_ip: nodePingAddress, is_default: true, warn_capacity: 1000 }
    ],
    show_rank: true,
    elite_pass_basic_info: require('./_elitePass').basicInfo(account),
    rank_info: {
      account_id: account.uid,
      season_id: seasonCheck.season.seasonId,
      rank: nr.rank,
      max_rank: nr.maxRank,
      ranking_points: nr.points,
      show_rank: nr.showRank,
      // last_season_info intentionally OMITTED — see GetPlayerRankingInfo: a
      // prior season triggers the past-season popup whose particle animation
      // crashes the 1.70 client. Fresh accounts have no completed prior season.
      match_token_num: nr.tokenNum,
      ranking_bot_points: 0,
      peak_rank_pos: 0
    },
    return_at: 0,
    network_log_url: serverUrl(ctx) + '/',
    ping_addr_desc_list: [
      {ip: matchHost, is_traceroute: false}
    ],
    ip_region: region,
    ranking_peak_threshold: 0,
    last_login_at: account.token_created_at || 0,
    is_anti_addiction_open: false,
    // --- remaining LoginRes fields ---------------------------------------
    // NOTE: proto3 does not put default scalars (0 / "" / false) on the wire,
    // so the zero-valued ones below won't appear in a defaults:false decode —
    // the client reads them as their defaults regardless. They are listed for
    // completeness; message/enum fields ARE emitted so the client sees them.

    age_state: 2,                       // tcp.AgeState ADULT (avoids under-age limits)
    ab_test_choices: { choices: [] },
    mem_value: '',
    register_variant: 0,
    weapon_rack: { weapon_ids: (account.weapon_rack && account.weapon_rack.weapon_ids) || [] },
    vehicle_display: 0,
    gloo_display: 0,
    clan_channel_secret: (account.clan && account.clan.channel_secret) || '',
    check_name: [],
    skyboard_display: 0,
    mic_muted_seconds: 0,
    is_optional_item_ab_test: false
    // blacklist (field 49) intentionally OMITTED: a non-null blacklist makes the
    // client (ProcessLastLoginRes) treat the account as forbidden.
  };
}

module.exports = {
  endpoint: 'GetLoginData',
  reqType: 'LoginReq',
  resType: 'LoginRes',
  handler: handleGetLoginData
};
