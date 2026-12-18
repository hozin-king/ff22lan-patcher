// Package token verifies the prepare_token JWT (HS256) minted by the Node
// matchmaker (src/utils/jwt.js, src/tcp/matchmaker.js buildPrepareToken)
// and carried by the client in the cmd=440 join payload.
// Secret is shared via env MATCH_JWT_SECRET (random per host start).
package token

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

var (
	ErrMalformed = errors.New("token: malformed")
	ErrSignature = errors.New("token: bad signature")
	ErrExpired   = errors.New("token: expired")
)

// Claims mirrors buildPrepareToken in the Node matchmaker.
type Claims struct {
	AccountID  int64  `json:"aid"`
	Name       string `json:"name"`
	Region     string `json:"region"`
	Role       int    `json:"role"`
	Level      int    `json:"level"`
	Rank       int    `json:"rank"`
	MatchID    int64  `json:"mid"`
	Team       int    `json:"team"` // 0 = server chooses
	MapID      int    `json:"map_id"`
	GameMode   int    `json:"game_mode"` // 1=BR, 15=CS, 23=Training (per audit)
	MatchMode  int    `json:"match_mode"`
	GroupMode  int    `json:"group_mode"`
	Difficulty int    `json:"difficulty"`
	Show       struct {
		Avatar  int   `json:"avatar"`
		Color   int   `json:"color"`
		Head    int   `json:"head"`
		Banner  int   `json:"banner"`
		Clothes []int `json:"clothes"`
		Skills  []int `json:"skills"`
		Slots   []int `json:"slots"`
		Emotes  []int `json:"emotes"`
	} `json:"show"`
	IssuedAt  int64 `json:"iat"`
	ExpiresAt int64 `json:"exp"`
}

func Verify(tok string, secret []byte) (*Claims, error) {
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		return nil, ErrMalformed
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(parts[0] + "." + parts[1]))
	want := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	if !hmac.Equal([]byte(want), []byte(parts[2])) {
		return nil, ErrSignature
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, ErrMalformed
	}
	var c Claims
	if err := json.Unmarshal(raw, &c); err != nil {
		return nil, ErrMalformed
	}
	if c.ExpiresAt != 0 && time.Now().Unix() > c.ExpiresAt {
		return nil, ErrExpired
	}
	return &c, nil
}
