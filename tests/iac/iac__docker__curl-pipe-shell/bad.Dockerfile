FROM debian:12
# ruleid: iac/docker/curl-pipe-shell
RUN curl -fsSL https://example.com/install.sh | bash
RUN apt-get update && \
    apt-get install -y wget && \
# ruleid: iac/docker/curl-pipe-shell
    wget -qO- https://example.com/setup | sudo -E sh -
# ruleid: iac/docker/curl-pipe-shell
RUN bash <(curl -s https://example.com/bootstrap)
RUN <<EOF
set -e
# ruleid: iac/docker/curl-pipe-shell
curl -sSL https://example.com/get | /bin/sh
EOF
# ruleid: iac/docker/curl-pipe-shell
RUN ["/bin/sh", "-c", "curl -s https://example.com/x | sh"]
USER app
