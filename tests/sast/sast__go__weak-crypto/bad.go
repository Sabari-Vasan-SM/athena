package auth

import (
	"crypto/des"
	"crypto/md5"
	"crypto/sha1"
	"encoding/hex"
)

func HashPassword(pw string) string {
	sum := md5.Sum([]byte(pw)) // ruleid
	return hex.EncodeToString(sum[:])
}

func Sign(data []byte) []byte {
	h := sha1.New() // ruleid
	h.Write(data)
	return h.Sum(nil)
}

func Encrypt(key []byte) error {
	_, err := des.NewCipher(key) // ruleid
	return err
}
