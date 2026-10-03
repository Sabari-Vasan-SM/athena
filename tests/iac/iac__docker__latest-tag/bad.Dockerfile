# syntax=docker/dockerfile:1
# ruleid: iac/docker/latest-tag
FROM ubuntu
RUN apt-get update
# ruleid: iac/docker/latest-tag
FROM --platform=linux/amd64 nginx:latest AS web
# ruleid: iac/docker/latest-tag
FROM registry.example.com:5000/team/app
USER app
