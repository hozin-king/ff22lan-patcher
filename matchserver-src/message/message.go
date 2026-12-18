// Package message builds/parses match payloads. Payloads are NOT protobuf:
// each is a GCommon::UDPClientMessageBase with fixed-width little-endian
// fields (ENABLE_FAST_PROTO=false), strings int32-len+UTF-8, lists
// int16-count+elements. Layouts below are from protocol/UDP_MATCH_PROTOCOL.md
// (verified live by the original authors); fields marked TODO are not yet
// mapped and must be recovered from message/*.go disassembly + DWARF types
// before this server can replace the binary.
//
// Original message builders (65 symbols) are inventoried in
// match.OriginalFuncs under system "Message"/package message; each becomes
// a builder here: PlayerJoin, JoinMatchResWithMatchTime, BRGRI, TrainingGRI,
// CSShop, AddPickup, KnockDown, PlayerDead, SafeZoneChange, TakeDamage,
// ShowDamage, SyncInventoryWithCapacity, AttachmentChanged, BattleFlagSync,
// CatapultLaunch, DoAction, ForceTeleport, InitVehicleState,
// BuildUDPVehicleSync, UDPAirdropState, UDPZeppelinState, VehicleExplosion,
// AddPhyxShield, ResyncIcewalls, SendInGameMessages, Training* shop/wheel/
// music/pet-racer, etc.
package message

import (
	"encoding/binary"
	"errors"
	"math"
	"regexp"
	"time"
)

// Writer is a little-endian FastBinaryWriter equivalent.
type Writer struct{ Buf []byte }

func (w *Writer) U8(v byte) { w.Buf = append(w.Buf, v) }
func (w *Writer) Bool(v bool) {
	if v {
		w.U8(1)
	} else {
		w.U8(0)
	}
}
func (w *Writer) U16(v uint16) { w.Buf = binary.LittleEndian.AppendUint16(w.Buf, v) }
func (w *Writer) I16(v int16)  { w.U16(uint16(v)) }
func (w *Writer) U32(v uint32) { w.Buf = binary.LittleEndian.AppendUint32(w.Buf, v) }
func (w *Writer) I32(v int32)  { w.U32(uint32(v)) }
func (w *Writer) U64(v uint64) { w.Buf = binary.LittleEndian.AppendUint64(w.Buf, v) }
func (w *Writer) F32(v float32) {
	w.U32(math.Float32bits(v))
}
func (w *Writer) Str(s string) { w.I32(int32(len(s))); w.Buf = append(w.Buf, s...) }
func (w *Writer) Bytes(b []byte) {
	w.Buf = append(w.Buf, b...)
}

// HelloRes is S2C_Hello_Res (cmd=1, send_option=1):
// keyLen(i32)|SessionKey|OrderID(u16)|RequiredID(u16)|EnableFastProto(u8).
// EnableFastProto must stay 0 (fixed-width serialization).
func HelloRes(sessionKey string, orderID, requiredID uint16) []byte {
	w := &Writer{}
	w.Str(sessionKey)
	w.U16(orderID)
	w.U16(requiredID)
	w.U8(0)
	return w.Buf
}

var jwtRe = regexp.MustCompile(`eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9[A-Za-z0-9_\-.]+`)

// ExtractJWT scans a cmd=440 payload for the prepare_token. The nominal
// struct offsets do not line up on the live 1.70 payload, so the original
// (message/joinreq.go:ExtractJWT) scans for the fixed HS256 header marker.
func ExtractJWT(payload []byte) string { return jwtRe.FindString(string(payload)) }

var ErrJoinReqShort = errors.New("message: join req short")

// JoinMatchRes builds cmd=100 (LGIGCGIDOKP) with the verified-accepted
// skeleton: result=0 accepts; match id, server time, seed and the FEAMHOEGDAG
// bool must be non-zero or the client aborts scene init and the loading
// mask never lifts. Remaining fields are zero/empty per the documented
// layout; exact field semantics TODO from message/message.go disassembly.
func JoinMatchRes(matchID uint64, seed uint32) []byte {
	w := &Writer{}
	w.U32(0)                         // result: 0 = accept
	w.U64(matchID)                   // TODO confirm which u64 is DGCJANAMDBJ
	w.U64(uint64(time.Now().Unix())) // ServerTime HINHHMCOFLD
	w.U64(0)
	w.I32(int32(seed)) // MatchSeed FMMDBCOBGDM (non-zero)
	w.U8(0)
	w.U32(0)
	w.U16(0)
	w.U32(0)
	w.U32(0)
	// PGKJDKIJGJD{i16, 3xi32, 3xi32, f32, f32}
	w.I16(0)
	for i := 0; i < 6; i++ {
		w.I32(0)
	}
	w.F32(0)
	w.F32(0)
	w.I16(0) // list<i32>
	w.I16(0) // list<u32>
	w.I16(0) // list<msg>
	w.U32(0)
	w.U32(0)
	for i := 0; i < 5; i++ {
		w.Bool(i == 0) // FEAMHOEGDAG=true among these; TODO exact index
	}
	w.U32(0)
	for i := 0; i < 3; i++ {
		w.Bool(false)
	}
	// EKHEMGJLHDC{string,string,bool,list<byte>}
	w.Str("")
	w.Str("")
	w.Bool(false)
	w.I16(0)
	w.Bool(false)
	return w.Buf
}

// --- Replication (cmd 500 PRI / 501 GRI / 118 BindPRI) --------------------
// Block: blockLen(u16) then tuples [typeCode u8][fieldId u8][value LE].
// typeCode: 0=i8 1=u8 2=i16 3=u16 4=i32 5=u32 6=bool 7=f32 8=u64 9=i64.

type RepField struct {
	TypeCode byte
	FieldID  byte
	Value    uint64 // raw bits; f32 via math.Float32bits
}

func ReplicationBlock(fields []RepField) []byte {
	body := &Writer{}
	for _, f := range fields {
		body.U8(f.TypeCode)
		body.U8(f.FieldID)
		switch f.TypeCode {
		case 0, 1, 6:
			body.U8(byte(f.Value))
		case 2, 3:
			body.U16(uint16(f.Value))
		case 4, 5, 7:
			body.U32(uint32(f.Value))
		case 8, 9:
			body.U64(f.Value)
		}
	}
	w := &Writer{}
	w.U16(uint16(len(body.Buf)))
	w.Bytes(body.Buf)
	return w.Buf
}

// PRIEntry wraps one entity block for cmd=500: [RepID u32][outerLen u16][block].
func PRIEntry(repID uint32, block []byte) []byte {
	w := &Writer{}
	w.U32(repID)
	w.U16(uint16(len(block)))
	w.Bytes(block)
	return w.Buf
}

// BindPRI builds cmd=118: [count u32] then [RepID u32][EntityType u8][EntityGameID u32].
// EntityType 1=Player 3=Vehicle 5=OilDrum; local player must be first type-1.
type BindEntry struct {
	RepID    uint32
	Type     byte
	EntityID uint32
}

func BindPRI(entries []BindEntry) []byte {
	w := &Writer{}
	w.U32(uint32(len(entries)))
	for _, e := range entries {
		w.U32(e.RepID)
		w.U8(e.Type)
		w.U32(e.EntityID)
	}
	return w.Buf
}

// PlayerHPBlock is the minimal PRI block that makes a player alive:
// VarID 0 cur_hp / 1 max_hp, u16 (typeCode 3). Full PRI field table is in
// UDP_MATCH_PROTOCOL.md (VarIDs 0..39); expand here per system.
func PlayerHPBlock(cur, max uint16) []byte {
	return ReplicationBlock([]RepField{
		{3, 0, uint64(cur)},
		{3, 1, uint64(max)},
	})
}

// CSGRIBlock builds the Clash Squad GRI (cmd=501): field1 maxRound u8,
// field2 currentRound u8 (0-based), field3 (phase<<16)|param u32 (main gate),
// field4 matchPoint u8, field5 (drawState<<16)|timer u32, field6 airdropSync u32.
// Phase: 0 Waiting 1 Prepare 2 Fight 3 Post 4 Cutscene 5 Introduction.
func CSGRIBlock(maxRound, curRound byte, phase uint16, param uint16) []byte {
	return ReplicationBlock([]RepField{
		{1, 1, uint64(maxRound)},
		{1, 2, uint64(curRound)},
		{5, 3, uint64(phase)<<16 | uint64(param)},
		{1, 4, 0},
		{5, 5, 0},
		{5, 6, 0},
	})
}

// BattleStart builds cmd=110: string key | u64 roomID | u64 battleID.
// Drives waiting-island -> battle scene (also for CS). Send only on the
// first connection; the battle connection re-joins with fresh HELLO+440.
func BattleStart(key string, roomID, battleID uint64) []byte {
	w := &Writer{}
	w.Str(key)
	w.U64(roomID)
	w.U64(battleID)
	return w.Buf
}
