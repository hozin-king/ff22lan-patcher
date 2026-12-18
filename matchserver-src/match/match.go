// Package match is the clean-room match core. It mirrors the original
// layout (match.go, session.go, manager.go, handlers.go, battleroyale.go,
// br_bots.go, training.go, lonewolf.go, deathmatch.go, round.go,
// safezone.go, vehicle.go, skills.go, loot.go, economy.go, shop.go,
// purchase.go, results.go, ...) — see OriginalFiles/OriginalFuncs in
// inventory.go for the complete work list. Nothing is dropped: every mode
// and system of the original has a home here, initially as a stub that
// logs TODO, to be filled per system against protocol docs + DWARF types +
// disassembly, and verified against a real client before replacing the
// binary in the APK.
package match

import (
	"log"
	"net"
	"sync"
	"time"

	"ff22lan/matchserver/cmd"
	"ff22lan/matchserver/packet"
	"ff22lan/matchserver/token"
)

// Mode from prepare_token game_mode (Node matchmaker / GameOpeningInfo).
type Mode int

const (
	ModeUnknown    Mode = 0
	ModeBR         Mode = 1  // Battle Royale ranked, Bermuda
	ModeCS         Mode = 15 // Clash Squad (also 41/52 client-side)
	ModeTraining   Mode = 23 // Training (match_mode 5, map 7)
	ModeLoneWolf   Mode = -1 // TODO game_mode value from lonewolf.go
	ModeDeathmatch Mode = -2 // TODO game_mode value from deathmatch.go
	// Custom room is not a mode: room matches arrive with the room's
	// game_mode/map and team pre-assigned in the token (team 1/2).
)

type Config struct {
	JWTSecret      []byte
	TEAKey         []byte // from SussNtf secret hex; matchmaker uses fixed hex
	BotEnabled     bool   // MATCH_BOT
	CSBot          bool   // MATCH_CS_BOT (bootstrap currently does NOT set it)
	BRBots         int    // MATCH_BR_BOTS
	ResultDir      string // RESULT_DIR; .result-<id>.json for Node settlement
	UnlimitedMoney bool   // MATCH_UNLIMITED_MONEY
	InfiniteGloo   bool   // MATCH_INFINITE_GLOO
}

type Session struct {
	Addr     *net.UDPAddr
	Claims   *token.Claims
	EntityID uint32
	RepID    uint32
	Team     int
	HP       uint16
	Pos      [3]float32
	Joined   time.Time
	// TODO per player.go/session.go DWARF: inventory, equip, skills, EP,
	// knockdown state, vehicle, spectator target, reconnect key, seq/order
	// reliability windows (Writer retransmit), cosmetics from token.Show.
}

type Match struct {
	ID       int64
	Mode     Mode
	MapID    int
	mu       sync.Mutex
	sessions map[int64]*Session // account id -> session (humans + dummy/bot sessions)
	Started  time.Time
	// TODO per match.go DWARF: phase, zone, loot world, vehicles, walls,
	// shields, airdrops, bots, round state (CS), training state, results.
}

type Manager struct {
	cfg     Config
	mu      sync.Mutex
	matches map[int64]*Match
	Send    func(addr *net.UDPAddr, p *packet.Packet) error
}

func NewManager(cfg Config) *Manager {
	return &Manager{cfg: cfg, matches: map[int64]*Match{}}
}

func (m *Manager) Join(claims *token.Claims, addr *net.UDPAddr) *Match {
	m.mu.Lock()
	defer m.mu.Unlock()
	mt, ok := m.matches[claims.MatchID]
	if !ok {
		mt = &Match{ID: claims.MatchID, Mode: Mode(claims.GameMode), MapID: claims.MapID,
			sessions: map[int64]*Session{}, Started: time.Now()}
		m.matches[claims.MatchID] = mt
		mt.setup(m.cfg)
	}
	mt.mu.Lock()
	mt.sessions[claims.AccountID] = &Session{Addr: addr, Claims: claims,
		Team: claims.Team, HP: 200, Joined: time.Now()}
	mt.mu.Unlock()
	return mt
}

// setup mirrors setupMatch: mode flags, bot allocation rules.
// Known original behaviour to preserve/fix deliberately:
//   - BR: bots spawn (spawnBRBots) when MATCH_BOT on.
//   - CS: bot slots only when MATCH_CS_BOT set (bootstrap gap = empty CS).
//   - Training: NO bots in original (stepTraining only respawn/minigame/
//     PRI/GRI) — dummy training sessions are new work, see training.go.
func (mt *Match) setup(cfg Config) {
	log.Printf("[match %d] setup mode=%d map=%d bot=%v csBot=%v brBots=%d",
		mt.ID, mt.Mode, mt.MapID, cfg.BotEnabled, cfg.CSBot, cfg.BRBots)
	// TODO: seed world (BR Bermuda colliders/nav are ~4.5MB embedded
	// gobytes in the original — data extraction is its own work item),
	// loot, vehicles, zone, CS arenas, training loadout.
}

// Route dispatches an in-match packet via the routeMatch table.
// Every handler is a stub in systems.go until implemented per system.
func (mt *Match) Route(s *Session, p *packet.Packet) {
	name, ok := cmd.RouteMatch[p.Cmd]
	if !ok {
		log.Printf("[match %d] unknown cmd=%d (%s) len=%d", mt.ID, p.Cmd, cmd.All[p.Cmd], len(p.Payload))
		return
	}
	if h, ok := handlers[name]; ok {
		h(mt, s, p)
		return
	}
	log.Printf("[match %d] TODO handler %s cmd=%d len=%d", mt.ID, name, p.Cmd, len(p.Payload))
}

// Step advances the match tick; per-mode steppers are in systems.go.
// Original: serverTick/tickAt, stepTraining, advanceBattleRoyale,
// advancePhase (CS), advanceLoneWolf, stepZone, stepBRBots, stream*.
func (mt *Match) Step(now time.Time) {
	switch mt.Mode {
	case ModeBR:
		mt.stepBR(now)
	case ModeCS:
		mt.stepCS(now)
	case ModeTraining:
		mt.stepTraining(now)
	case ModeLoneWolf:
		mt.stepLoneWolf(now)
	case ModeDeathmatch:
		mt.stepDeathmatch(now)
	}
}
