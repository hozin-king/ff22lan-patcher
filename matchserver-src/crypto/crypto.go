// Package crypto implements the wire crypto of the FF 1.70 UDP match
// protocol: CRC7 packet checksum and modified TEA (QQ/Tencent CBC variant).
//
// Provenance: protocol/UDP_MATCH_PROTOCOL.md in the unpacked Node server
// (itself RE'd from the client libil2cpp: GCommon::UDPChecksum::CRC7,
// GCommon::NetworkCryptologyUtil). The original Go binary exposes the same
// surface: libmadoka/match-server/crypto.{TeaEncrypt,TeaDecrypt,crc7Table}.
//
// NOT YET VERIFIED byte-for-byte against libmatchserver.so: the CRC7 table
// is generated at init (BSS, 0x8000 bytes) so it cannot be diffed from the
// file image; verification needs a captured packet or disassembly of
// crypto.init.0 / teaEncryptECB. Round-trip tests only prove self-consistency.
package crypto

import (
	"crypto/rand"
	"encoding/binary"
	"errors"
)

var (
	ErrTeaBadInput   = errors.New("crypto: tea bad input")
	ErrTeaBadPadding = errors.New("crypto: tea bad padding")
)

// --- CRC7 -----------------------------------------------------------------
// 7-bit CRC, polynomial 0x09, seed 0, computed over packet bytes [2:]
// (everything except msg_key and the crc byte itself), masked & 0x7F.

// Bitwise form. The original uses a generated table (crypto.crc7Table);
// equivalence of this bitwise form with that table is TODO-verify against a
// captured packet before trusting it on the wire.
func CRC7(seed byte, data []byte) byte {
	crc := seed
	for _, v := range data {
		crc ^= v
		for b := 0; b < 8; b++ {
			if crc&0x40 != 0 {
				crc = ((crc << 1) ^ 0x09) & 0x7F
			} else {
				crc = (crc << 1) & 0x7F
			}
		}
	}
	return crc & 0x7F
}

// --- TEA (modified CBC, QQ variant) ---------------------------------------
// 16-round TEA, delta 0x9E3779B9, 16-byte key (4x u32 LE).
// Plaintext framing before CBC: [padLen byte][2 salt bytes][payload]
// [7 zero bytes][padLen random bytes], total multiple of 8.
// padLen = (8 - (len(payload)+10)%8) % 8, stored in the low 3 bits of byte 0
// (upper bits random). CBC chaining XORs with previous ciphertext block;
// first block XORs with zeros. This is the classic Tencent TEA layout the
// protocol doc describes ("1-byte padding-count header, 2 salt bytes,
// 7 trailing zero bytes").

const teaDelta = 0x9E3779B9

func teaEncryptBlock(v0, v1 uint32, k [4]uint32) (uint32, uint32) {
	var sum uint32
	for i := 0; i < 16; i++ {
		sum += teaDelta
		v0 += ((v1 << 4) + k[0]) ^ (v1 + sum) ^ ((v1 >> 5) + k[1])
		v1 += ((v0 << 4) + k[2]) ^ (v0 + sum) ^ ((v0 >> 5) + k[3])
	}
	return v0, v1
}

func teaDecryptBlock(v0, v1 uint32, k [4]uint32) (uint32, uint32) {
	var sum uint32 = teaDelta
	sum <<= 4 // delta*16 (mod 2^32)
	for i := 0; i < 16; i++ {
		v1 -= ((v0 << 4) + k[2]) ^ (v0 + sum) ^ ((v0 >> 5) + k[3])
		v0 -= ((v1 << 4) + k[0]) ^ (v1 + sum) ^ ((v1 >> 5) + k[1])
		sum -= teaDelta
	}
	return v0, v1
}

func parseKey(key []byte) ([4]uint32, error) {
	if len(key) != 16 {
		return [4]uint32{}, ErrTeaBadInput
	}
	var k [4]uint32
	for i := range k {
		k[i] = binary.LittleEndian.Uint32(key[i*4:])
	}
	return k, nil
}

func TeaEncrypt(plain, key []byte) ([]byte, error) {
	k, err := parseKey(key)
	if err != nil {
		return nil, err
	}
	padLen := (8 - (len(plain)+10)%8) % 8
	total := 1 + 2 + len(plain) + 7 + padLen
	buf := make([]byte, total)
	if _, err := rand.Read(buf); err != nil {
		return nil, err
	}
	buf[0] = (buf[0] & 0xF8) | byte(padLen)
	copy(buf[3:], plain)
	for i := 0; i < 7; i++ {
		buf[3+len(plain)+i] = 0
	}
	out := make([]byte, total)
	var prev0, prev1 uint32 // IV = 0
	for off := 0; off < total; off += 8 {
		v0 := binary.LittleEndian.Uint32(buf[off:]) ^ prev0
		v1 := binary.LittleEndian.Uint32(buf[off+4:]) ^ prev1
		v0, v1 = teaEncryptBlock(v0, v1, k)
		binary.LittleEndian.PutUint32(out[off:], v0)
		binary.LittleEndian.PutUint32(out[off+4:], v1)
		prev0, prev1 = v0, v1
	}
	return out, nil
}

func TeaDecrypt(cipher, key []byte) ([]byte, error) {
	k, err := parseKey(key)
	if err != nil {
		return nil, err
	}
	if len(cipher) == 0 || len(cipher)%8 != 0 {
		return nil, ErrTeaBadInput
	}
	out := make([]byte, len(cipher))
	var prev0, prev1 uint32
	for off := 0; off < len(cipher); off += 8 {
		c0 := binary.LittleEndian.Uint32(cipher[off:])
		c1 := binary.LittleEndian.Uint32(cipher[off+4:])
		v0, v1 := teaDecryptBlock(c0, c1, k)
		binary.LittleEndian.PutUint32(out[off:], v0^prev0)
		binary.LittleEndian.PutUint32(out[off+4:], v1^prev1)
		prev0, prev1 = c0, c1
	}
	padLen := int(out[0] & 0x07)
	if len(out) < 10+padLen {
		return nil, ErrTeaBadPadding
	}
	end := len(out) - padLen - 7
	for i := end; i < len(out)-padLen; i++ {
		if out[i] != 0 {
			return nil, ErrTeaBadPadding
		}
	}
	return out[3:end], nil
}
