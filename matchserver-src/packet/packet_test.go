package packet

import (
	"bytes"
	"encoding/hex"
	"testing"
)

var key, _ = hex.DecodeString("00112233445566778899aabbccddeeff")

func TestRoundTripReliableEncrypted(t *testing.T) {
	p := &Packet{SendOption: 2, Cmd: 440, SeqID: 7, OrderID: 3, Flags: 1,
		Payload: []byte("hello join payload with jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.x.y")}
	b, err := p.Encode(key)
	if err != nil {
		t.Fatal(err)
	}
	if b[0] != MsgKey || len(b) <= 12 {
		t.Fatalf("bad framing % x", b[:12])
	}
	q, err := Decode(b, key)
	if err != nil {
		t.Fatal(err)
	}
	if q.Cmd != 440 || q.SeqID != 7 || q.OrderID != 3 || !bytes.Equal(q.Payload, p.Payload) {
		t.Fatalf("mismatch %+v", q)
	}
}

func TestRoundTripUnreliablePlainAndAck(t *testing.T) {
	p := &Packet{SendOption: 4, Cmd: 501, Payload: []byte{6, 0, 1, 1, 7}}
	b, _ := p.Encode(key)
	q, err := Decode(b, key)
	if err != nil || !bytes.Equal(q.Payload, p.Payload) {
		t.Fatalf("%v %+v", err, q)
	}
	ack, err := Decode(BuildAck(42, 0), key)
	if err != nil || ack.Cmd != 2 || len(ack.Payload) != 6 {
		t.Fatalf("ack %v %+v", err, ack)
	}
}

func TestCRCTamperAndGzip(t *testing.T) {
	p := &Packet{SendOption: 2, Cmd: 100, Flags: 3, Payload: bytes.Repeat([]byte("A"), 200)}
	b, err := p.Encode(key)
	if err != nil {
		t.Fatal(err)
	}
	q, err := Decode(b, key)
	if err != nil || !bytes.Equal(q.Payload, p.Payload) {
		t.Fatalf("gzip+tea %v", err)
	}
	b[len(b)-1] ^= 0xFF
	if _, err := Decode(b, key); err != ErrCRC {
		t.Fatalf("want ErrCRC got %v", err)
	}
}
