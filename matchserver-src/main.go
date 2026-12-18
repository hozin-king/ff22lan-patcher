// Command matchserver is the clean-room rebuild of libmatchserver.so
// (original: Go module libmadoka/match-server, GOOS=android GOARCH=arm64,
// run by ServerBootstrap as a separate process on UDP :10100).
//
// Env (original names): MATCH_JWT_SECRET, MATCH_BOT, MATCH_CS_BOT,
// MATCH_BR_BOTS, RESULT_DIR, GAME_SERVER_PORT, MATCH_UNLIMITED_MONEY,
// MATCH_INFINITE_GLOO, REDIS_URL (fleet/bus; unused in LAN embedded mode).
// Arg: listen address (e.g. :10100) overrides GAME_SERVER_PORT.
package main

import (
	"encoding/hex"
	"log"
	"net"
	"os"
	"strconv"

	"ff22lan/matchserver/cmd"
	"ff22lan/matchserver/match"
	"ff22lan/matchserver/message"
	"ff22lan/matchserver/packet"
	"ff22lan/matchserver/token"
)

func envBool(k string) bool { v, _ := strconv.ParseBool(os.Getenv(k)); return v }
func envInt(k string) int   { v, _ := strconv.Atoi(os.Getenv(k)); return v }

func main() {
	addr := ":10100"
	if p := os.Getenv("GAME_SERVER_PORT"); p != "" {
		addr = ":" + p
	}
	if len(os.Args) > 1 {
		addr = os.Args[1]
	}
	// TEA key = SussNtf secret hex (matchmaker fixed value; env override).
	teaHex := os.Getenv("MATCH_TEA_KEY_HEX")
	if teaHex == "" {
		teaHex = "00112233445566778899aabbccddeeff"
	}
	teaKey, err := hex.DecodeString(teaHex)
	if err != nil {
		log.Fatalf("MATCH_TEA_KEY_HEX: %v", err)
	}
	cfg := match.Config{
		JWTSecret:      []byte(os.Getenv("MATCH_JWT_SECRET")),
		TEAKey:         teaKey,
		BotEnabled:     envBool("MATCH_BOT"),
		CSBot:          envBool("MATCH_CS_BOT"),
		BRBots:         envInt("MATCH_BR_BOTS"),
		ResultDir:      os.Getenv("RESULT_DIR"),
		UnlimitedMoney: envBool("MATCH_UNLIMITED_MONEY"),
		InfiniteGloo:   envBool("MATCH_INFINITE_GLOO"),
	}
	mgr := match.NewManager(cfg)

	udpAddr, err := net.ResolveUDPAddr("udp", addr)
	if err != nil {
		log.Fatal(err)
	}
	conn, err := net.ListenUDP("udp", udpAddr)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("[mm-udp] listening %s bot=%v csBot=%v", addr, cfg.BotEnabled, cfg.CSBot)

	send := func(to *net.UDPAddr, p *packet.Packet) error {
		b, err := p.Encode(cfg.TEAKey)
		if err != nil {
			return err
		}
		_, err = conn.WriteToUDP(b, to)
		return err
	}
	mgr.Send = send

	type peer struct {
		claims *token.Claims
		mt     *match.Match
		sess   *match.Session
	}
	peers := map[string]*peer{}
	buf := make([]byte, 65536)
	for {
		n, from, err := conn.ReadFromUDP(buf)
		if err != nil {
			log.Printf("read: %v", err)
			continue
		}
		p, err := packet.Decode(buf[:n], cfg.TEAKey)
		if err != nil {
			log.Printf("[mm-udp] decode %s: %v", from, err)
			continue
		}
		if p.IsReliable() {
			conn.WriteToUDP(packet.BuildAck(p.SeqID, 0), from)
		}
		key := from.String()
		switch p.Cmd {
		case cmd.CmdHello: // 1: reply S2C_Hello_Res, send_option 1
			// TODO session key/order ids per session.go; plain (flags=0).
			send(from, &packet.Packet{SendOption: 1, Cmd: 1,
				Payload: message.HelloRes("ff22lan", 0, 0)})
		case cmd.CmdAck: // 2: reliability ack -> Writer.HandleAck TODO
		case cmd.CmdPing: // 3: echo TODO timesync
			send(from, &packet.Packet{SendOption: 0, Cmd: 3, Payload: p.Payload})
		case cmd.CmdJoinPrepare, cmd.CmdJoinPost: // 439/440
			jwt := message.ExtractJWT(p.Payload)
			claims, err := token.Verify(jwt, cfg.JWTSecret)
			if err != nil {
				log.Printf("[mm-udp] join %s: token %v (stub fallback TODO)", from, err)
				continue
			}
			mt := mgr.Join(claims, from)
			peers[key] = &peer{claims: claims, mt: mt}
			// Join sequence (verified order): cmd100 result -> cmd101
			// PlayerJoin (TODO builder) -> cmd130 JoinMatchFinished ->
			// cmd110 BattleStart on first conn only -> BindPRI/PRI/GRI.
			send(from, &packet.Packet{SendOption: 2, Cmd: 100, Flags: 1,
				Payload: message.JoinMatchRes(uint64(claims.MatchID), 1)})
			log.Printf("[mm-udp] join aid=%d mid=%d mode=%d team=%d",
				claims.AccountID, claims.MatchID, claims.GameMode, claims.Team)
		default:
			if pr, ok := peers[key]; ok && pr.mt != nil {
				pr.mt.Route(pr.sess, p)
			} else {
				log.Printf("[mm-udp] pre-join cmd=%d (%s) from %s", p.Cmd, cmd.All[p.Cmd], from)
			}
		}
	}
}
