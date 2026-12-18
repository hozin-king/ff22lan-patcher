// Package packet implements UDP match packet framing.
//
// Wire format (all little-endian), per protocol/UDP_MATCH_PROTOCOL.md:
//
//	Unreliable (8-byte header):
//	  msg_key(1)=0x6C | crc7(1) | send_option(1) | cmd(u16) | flags(1) | length(u16) | payload
//	Reliable (12-byte header):
//	  msg_key(1)=0x6C | crc7(1) | send_option(1) | cmd(u16) | seq_id(u16) | order_id(u16) | flags(1) | length(u16) | payload
//
// length = payload length on the wire (after encryption/compression).
// crc7: seed 0 over bytes [2:] (send_option .. end of payload).
// flags bit0 = TEA-encrypted, bit1 = gzip-compressed.
// Receive: gunzip (if bit1) then TEA-decrypt (if bit0). Send: reverse.
// IsReliable = cmd != 2 && send_option in {1,2,5}.
// send_option: 0 unreliable, 1 HELLO response, 2 reliable app, 3 kick,
// 4 replication (PRI/GRI, plaintext), 5 reliable variant.
// cmd 2 = ACK/keepalive, payload seq_id(u16)|ack_bits(u32), always unreliable.
package packet

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"errors"
	"io"

	"ff22lan/matchserver/crypto"
)

const MsgKey = 108 // 0x6C

var (
	ErrShort  = errors.New("packet: short")
	ErrMsgKey = errors.New("packet: bad msg key")
	ErrCRC    = errors.New("packet: crc7 mismatch")
	ErrGzip   = errors.New("packet: gzip")
)

type Packet struct {
	SendOption byte
	Cmd        uint16
	SeqID      uint16 // reliable only
	OrderID    uint16 // reliable only
	Flags      byte
	Payload    []byte // plaintext (decoded) / to-encode
}

func (p *Packet) IsReliable() bool {
	return p.Cmd != 2 && (p.SendOption == 1 || p.SendOption == 2 || p.SendOption == 5)
}

// Encode serializes p. If Flags&1, Payload is TEA-encrypted with key;
// if Flags&2, the (encrypted) payload is then gzipped.
func (p *Packet) Encode(key []byte) ([]byte, error) {
	payload := p.Payload
	var err error
	if p.Flags&1 != 0 {
		if payload, err = crypto.TeaEncrypt(payload, key); err != nil {
			return nil, err
		}
	}
	if p.Flags&2 != 0 {
		var buf bytes.Buffer
		zw := gzip.NewWriter(&buf)
		if _, err := zw.Write(payload); err != nil {
			return nil, err
		}
		if err := zw.Close(); err != nil {
			return nil, err
		}
		payload = buf.Bytes()
	}
	hdrLen := 8
	if p.IsReliable() {
		hdrLen = 12
	}
	out := make([]byte, hdrLen+len(payload))
	out[0] = MsgKey
	out[2] = p.SendOption
	binary.LittleEndian.PutUint16(out[3:], p.Cmd)
	off := 5
	if p.IsReliable() {
		binary.LittleEndian.PutUint16(out[off:], p.SeqID)
		binary.LittleEndian.PutUint16(out[off+2:], p.OrderID)
		off += 4
	}
	out[off] = p.Flags
	binary.LittleEndian.PutUint16(out[off+1:], uint16(len(payload)))
	copy(out[hdrLen:], payload)
	out[1] = crypto.CRC7(0, out[2:])
	return out, nil
}

// Decode parses one datagram, verifying msg_key and CRC7, then
// gunzipping/decrypting the payload per flags.
func Decode(datagram, key []byte) (*Packet, error) {
	if len(datagram) < 8 {
		return nil, ErrShort
	}
	if datagram[0] != MsgKey {
		return nil, ErrMsgKey
	}
	if crypto.CRC7(0, datagram[2:]) != datagram[1] {
		return nil, ErrCRC
	}
	p := &Packet{SendOption: datagram[2], Cmd: binary.LittleEndian.Uint16(datagram[3:])}
	off := 5
	if p.IsReliable() {
		if len(datagram) < 12 {
			return nil, ErrShort
		}
		p.SeqID = binary.LittleEndian.Uint16(datagram[off:])
		p.OrderID = binary.LittleEndian.Uint16(datagram[off+2:])
		off += 4
	}
	p.Flags = datagram[off]
	length := int(binary.LittleEndian.Uint16(datagram[off+1:]))
	off += 3
	if len(datagram) < off+length {
		return nil, ErrShort
	}
	payload := datagram[off : off+length]
	if p.Flags&2 != 0 {
		zr, err := gzip.NewReader(bytes.NewReader(payload))
		if err != nil {
			return nil, ErrGzip
		}
		if payload, err = io.ReadAll(zr); err != nil {
			return nil, ErrGzip
		}
	}
	if p.Flags&1 != 0 {
		var err error
		if payload, err = crypto.TeaDecrypt(payload, key); err != nil {
			return nil, err
		}
	}
	p.Payload = payload
	return p, nil
}

// BuildAck builds a cmd=2 ACK for a received reliable seq_id.
// ackBits is a bitmask of recently received seq ids relative to seqID
// (exact GenAckBits layout TODO-verify; 0 = ack only seqID itself).
func BuildAck(seqID uint16, ackBits uint32) []byte {
	payload := make([]byte, 6)
	binary.LittleEndian.PutUint16(payload, seqID)
	binary.LittleEndian.PutUint32(payload[2:], ackBits)
	p := &Packet{SendOption: 0, Cmd: 2, Payload: payload}
	b, _ := p.Encode(nil)
	return b
}
