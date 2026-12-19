// D1-backed store. All SQL lives here; src/app.js only sees this interface.
export function createD1Store(db) {
  const one = async (sql, ...binds) => db.prepare(sql).bind(...binds).first();
  const all = async (sql, ...binds) => (await db.prepare(sql).bind(...binds).all()).results ?? [];
  const run = async (sql, ...binds) => db.prepare(sql).bind(...binds).run();

  return {
    async createUser(u) {
      await run(
        `INSERT INTO users (id, username, display_name, bio, avatar_url, password_hash, created_at, updated_at, last_seen_at, device_public_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        u.id, u.username, u.display_name, u.bio, u.avatar_url, u.password_hash,
        u.created_at, u.updated_at, u.last_seen_at, u.device_public_key ?? "");
      return u;
    },
    getUserById: (id) => one(`SELECT * FROM users WHERE id = ?`, id),
    getUserByUsername: (name) => one(`SELECT * FROM users WHERE username = ? COLLATE NOCASE`, name),
    searchUsers: (q, limit) => all(
      `SELECT * FROM users WHERE username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\'
       ORDER BY username LIMIT ?`,
      `%${q.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`,
      `%${q.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`, limit),
    listUsers: (limit) => all(`SELECT * FROM users ORDER BY created_at DESC LIMIT ?`, limit),
    async updateProfile(id, f, ts) {
      await run(
        `UPDATE users SET display_name = ?, bio = ?, avatar_url = ?, updated_at = ? WHERE id = ?`,
        f.display_name, f.bio, f.avatar_url, ts, id);
      return this.getUserById(id);
    },
    touchSeen: (id, ts) => run(`UPDATE users SET last_seen_at = ? WHERE id = ?`, ts, id),

    createSession: (s) => run(
      `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, session_id, signing_key)
       VALUES (?, ?, ?, ?, ?, ?)`,
      s.token_hash, s.user_id, s.created_at, s.expires_at, s.session_id, s.signing_key),
    getSession: (tokenHash) => one(`SELECT * FROM sessions WHERE token_hash = ?`, tokenHash),
    getSessionById: (sid) => one(`SELECT * FROM sessions WHERE session_id = ?`, sid),
    deleteSession: (tokenHash) => run(`DELETE FROM sessions WHERE token_hash = ?`, tokenHash),
    deleteSessionById: (sid) => run(`DELETE FROM sessions WHERE session_id = ?`, sid),

    // Returns true if nonce was fresh (and records it), false on replay.
    async claimNonce(sessionId, nonce, expiresAt, ts) {
      await run(`DELETE FROM nonces WHERE expires_at < ?`, ts);
      try {
        await run(`INSERT INTO nonces (session_id, nonce, expires_at) VALUES (?, ?, ?)`,
          sessionId, nonce, expiresAt);
        return true;
      } catch { return false; } // PK conflict = replay
    },

    // Fixed-window counter; returns count in current window after increment.
    async hitRateLimit(bucket, windowMs, ts) {
      const windowStart = Math.floor(ts / windowMs) * windowMs;
      await run(
        `INSERT INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1)
         ON CONFLICT(bucket) DO UPDATE SET
           count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
           window_start = excluded.window_start`,
        bucket, windowStart);
      const row = await one(`SELECT count FROM rate_limits WHERE bucket = ?`, bucket);
      return row?.count ?? 1;
    },

    getFriendship: (a, b) => one(
      `SELECT * FROM friendships WHERE user_a = ? AND user_b = ?`, a, b),
    putFriendship: (r) => run(
      `INSERT INTO friendships (user_a, user_b, requester_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_a, user_b) DO UPDATE SET
         requester_id = excluded.requester_id, status = excluded.status, updated_at = excluded.updated_at`,
      r.user_a, r.user_b, r.requester_id, r.status, r.created_at, r.updated_at),
    deleteFriendship: (a, b) => run(
      `DELETE FROM friendships WHERE user_a = ? AND user_b = ?`, a, b),
    listFriendships: (userId, status) => status
      ? all(`SELECT * FROM friendships WHERE (user_a = ? OR user_b = ?) AND status = ? ORDER BY updated_at DESC`,
          userId, userId, status)
      : all(`SELECT * FROM friendships WHERE user_a = ? OR user_b = ? ORDER BY updated_at DESC`,
          userId, userId),

    addPrivateMessage: (m) => run(
      `INSERT INTO private_messages (id, sender_id, peer_id, body, created_at) VALUES (?, ?, ?, ?, ?)`,
      m.id, m.sender_id, m.peer_id, m.body, m.created_at),
    listPrivateMessages: (me, peer, after, limit) => all(
      `SELECT * FROM private_messages
       WHERE ((sender_id = ? AND peer_id = ?) OR (sender_id = ? AND peer_id = ?)) AND created_at > ?
       ORDER BY created_at ASC, id ASC LIMIT ?`,
      me, peer, peer, me, after, limit),

    addGlobalMessage: (m) => run(
      `INSERT INTO global_messages (id, sender_id, body, created_at) VALUES (?, ?, ?, ?)`,
      m.id, m.sender_id, m.body, m.created_at),
    listGlobalMessages: (after, limit) => all(
      `SELECT * FROM global_messages WHERE created_at > ? ORDER BY created_at ASC, id ASC LIMIT ?`,
      after, limit),

    async upsertScore(userId, f, ts) {
      await run(
        `INSERT INTO scores (user_id, score, kills, wins, matches, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           score   = MAX(score, excluded.score),
           kills   = MAX(kills, excluded.kills),
           wins    = MAX(wins, excluded.wins),
           matches = MAX(matches, excluded.matches),
           updated_at = excluded.updated_at`,
        userId, f.score, f.kills, f.wins, f.matches, ts);
      return one(`SELECT * FROM scores WHERE user_id = ?`, userId);
    },
    getScores: (ids) => ids.length
      ? all(`SELECT * FROM scores WHERE user_id IN (${ids.map(() => "?").join(",")})`, ...ids)
      : Promise.resolve([]),
    topScores: (limit) => all(
      `SELECT * FROM scores ORDER BY score DESC, kills DESC, updated_at ASC LIMIT ?`, limit),

    getManifest: () => one(`SELECT * FROM event_manifest WHERE id = 1`),
    setManifest: (m) => run(
      `INSERT INTO event_manifest (id, version, etag, events_json, updated_at) VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET version = excluded.version, etag = excluded.etag,
         events_json = excluded.events_json, updated_at = excluded.updated_at`,
      m.version, m.etag, m.events_json, m.updated_at),
  };
}
