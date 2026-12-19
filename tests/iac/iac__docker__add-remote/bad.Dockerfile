FROM alpine:3.20
# ruleid: iac/docker/add-remote
ADD https://example.com/tool.tar.gz /opt/
# ruleid: iac/docker/add-remote
ADD --chown=1000:1000 http://example.com/config.json /etc/app/
# ruleid: iac/docker/add-remote
ADD ["https://example.com/a.bin", "/opt/a.bin"]
USER app
