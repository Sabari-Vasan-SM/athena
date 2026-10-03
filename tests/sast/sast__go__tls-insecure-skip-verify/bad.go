package client

import (
	"crypto/tls"
	"net/http"
)

func New() *http.Client {
	tr := &http.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, // ruleid
	}
	cfg := &tls.Config{}
	cfg.InsecureSkipVerify = true // ruleid
	return &http.Client{Transport: tr}
}
