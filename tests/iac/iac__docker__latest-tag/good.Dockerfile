ARG BASE=node:22
FROM ${BASE} AS deps
FROM golang:1.23 AS build
FROM build AS test
FROM scratch AS empty
FROM alpine@sha256:beefdbd8a1da6d2915566fde36db9db0b524eb737fc57cd1367effd16dc0d06d
FROM registry.example.com:5000/team/app:1.2.3
USER app
