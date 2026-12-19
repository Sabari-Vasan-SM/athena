package client

import (
	"crypto/tls"
	"net/http"
)

func New(pool *x509.CertPool) *http.Client {
	tr := &http.Transport{
		TLSClientConfig: &tls.Config{RootCAs: pool, InsecureSkipVerify: false},
	}
	// InsecureSkipVerify: true disables certificate checks
	_ = "InsecureSkipVerify: true"
	return &http.Client{Transport: tr}
}
