package token

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"testing"
)

func sign(payload, secret string) string {
	h := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	p := base64.RawURLEncoding.EncodeToString([]byte(payload))
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(h + "." + p))
	return h + "." + p + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func TestVerify(t *testing.T) {
	tok := sign(`{"aid":10000001,"name":"Kas","mid":42,"team":1,"game_mode":15,"map_id":1}`, "s3cret")
	c, err := Verify(tok, []byte("s3cret"))
	if err != nil {
		t.Fatal(err)
	}
	if c.AccountID != 10000001 || c.MatchID != 42 || c.GameMode != 15 || c.Team != 1 {
		t.Fatalf("%+v", c)
	}
	if _, err := Verify(tok, []byte("wrong")); err != ErrSignature {
		t.Fatalf("want ErrSignature got %v", err)
	}
}
