package auth

import (
	"math/rand"
	"time"
)

const letters = "abcdefghijklmnopqrstuvwxyz0123456789"

func GenerateToken(n int) string {
	rand.Seed(time.Now().UnixNano())
	b := make([]byte, n)
	for i := range b {
		b[i] = letters[rand.Intn(len(letters))] // ruleid
	}
	return string(b)
}

func newSession() int64 {
	sessionID := rand.Int63() // ruleid
	return sessionID
}
