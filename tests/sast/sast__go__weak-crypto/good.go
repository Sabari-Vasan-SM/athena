package auth

import (
	"crypto/sha256"
	"encoding/hex"
)

type hasher struct{}

func (hasher) Sum(b []byte) []byte { return b }

func HashPassword(pw string) string {
	sum := sha256.Sum256([]byte(pw))
	// md5.Sum(data) is weak; do not use crypto/md5
	var md5 hasher
	_ = md5.Sum(nil)
	return hex.EncodeToString(sum[:])
}
