package game

import (
	"math/rand"
)

func RollDice() int {
	return rand.Intn(6) + 1
}

func Shuffle(deck []int) {
	rand.Shuffle(len(deck), func(i, j int) { deck[i], deck[j] = deck[j], deck[i] })
}
