// In-memory store with the same interface as d1-store.js.
// Used by unit tests and `npm run dev:node` — never in production.
export function createMemoryStore() {
  const users = new Map(), sessions = new Map(), friendships = new Map();
  const priv = [], glob = [], scores = new Map();
  const nonces = new Map(), rateLimits = new Map();
  let manifest = { id: 1, version: 0, etag: '"v0"', events_json: "[]", updated_at: 0 };
  const pairKey = (a, b) => `${a}\0${b}`;

  return {
    async createUser(u) {
      if ([...users.values()].some((x) => x.username.toLowerCase() === u.username.toLowerCase()))
        throw new Error("UNIQUE constraint failed: users.username");
      users.set(u.id, { ...u }); return u;
    },
    async getUserById(id) { return users.get(id) ?? null; },
    async getUserByUsername(name) {
      return [...users.values()].find((u) => u.username.toLowerCase() === name.toLowerCase()) ?? null;
    },
    async searchUsers(q, limit) {
      const s = q.toLowerCase();
      return [...users.values()]
        .filter((u) => u.username.toLowerCase().includes(s) || u.display_name.toLowerCase().includes(s))
        .sort((a, b) => a.username.localeCompare(b.username)).slice(0, limit);
    },
    async listUsers(limit) {
      return [...users.values()].sort((a, b) => b.created_at - a.created_at).slice(0, limit);
    },
    async updateProfile(id, f, ts) {
      const u = users.get(id); if (!u) return null;
      Object.assign(u, f, { updated_at: ts }); return u;
    },
    async touchSeen(id, ts) { const u = users.get(id); if (u) u.last_seen_at = ts; },

    async createSession(s) { sessions.set(s.token_hash, { ...s }); },
    async getSession(h) { return sessions.get(h) ?? null; },
    async getSessionById(sid) {
      return [...sessions.values()].find((s) => s.session_id === sid) ?? null;
    },
    async deleteSession(h) { sessions.delete(h); },
    async deleteSessionById(sid) {
      for (const [k, s] of sessions) if (s.session_id === sid) sessions.delete(k);
    },

    async claimNonce(sessionId, nonce, expiresAt, ts) {
      for (const [k, v] of nonces) if (v < ts) nonces.delete(k);
      const key = `${sessionId}\0${nonce}`;
      if (nonces.has(key)) return false;
      nonces.set(key, expiresAt);
      return true;
    },

    async hitRateLimit(bucket, windowMs, ts) {
      const windowStart = Math.floor(ts / windowMs) * windowMs;
      const cur = rateLimits.get(bucket);
      const next = cur && cur.window_start === windowStart
        ? { window_start: windowStart, count: cur.count + 1 }
        : { window_start: windowStart, count: 1 };
      rateLimits.set(bucket, next);
      return next.count;
    },

    async getFriendship(a, b) { return friendships.get(pairKey(a, b)) ?? null; },
    async putFriendship(r) { friendships.set(pairKey(r.user_a, r.user_b), { ...r }); },
    async deleteFriendship(a, b) { friendships.delete(pairKey(a, b)); },
    async listFriendships(userId, status) {
      return [...friendships.values()]
        .filter((r) => (r.user_a === userId || r.user_b === userId) && (!status || r.status === status))
        .sort((a, b) => b.updated_at - a.updated_at);
    },

    async addPrivateMessage(m) { priv.push({ ...m }); },
    async listPrivateMessages(me, peer, after, limit) {
      return priv
        .filter((m) => ((m.sender_id === me && m.peer_id === peer) ||
                        (m.sender_id === peer && m.peer_id === me)) && m.created_at > after)
        .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id)).slice(0, limit);
    },

    async addGlobalMessage(m) { glob.push({ ...m }); },
    async listGlobalMessages(after, limit) {
      return glob.filter((m) => m.created_at > after)
        .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id)).slice(0, limit);
    },

    async upsertScore(userId, f, ts) {
      const cur = scores.get(userId) ?? { user_id: userId, score: 0, kills: 0, wins: 0, matches: 0 };
      const row = {
        user_id: userId,
        score: Math.max(cur.score, f.score), kills: Math.max(cur.kills, f.kills),
        wins: Math.max(cur.wins, f.wins), matches: Math.max(cur.matches, f.matches),
        updated_at: ts,
      };
      scores.set(userId, row); return row;
    },
    async getScores(ids) { return ids.map((id) => scores.get(id)).filter(Boolean); },
    async topScores(limit) {
      return [...scores.values()]
        .sort((a, b) => b.score - a.score || b.kills - a.kills || a.updated_at - b.updated_at)
        .slice(0, limit);
    },

    async getManifest() { return { ...manifest }; },
    async setManifest(m) { manifest = { id: 1, ...m }; },
  };
}
