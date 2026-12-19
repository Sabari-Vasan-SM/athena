FROM debian:12
RUN curl -fsSLo /tmp/install.sh https://example.com/install.sh \
 && echo "0123456789abcdef  /tmp/install.sh" | sha256sum -c - \
 && sh /tmp/install.sh
RUN curl -s https://example.com/data.json | jq .version
RUN wget -q https://example.com/x.tar.gz && tar xzf x.tar.gz
USER app
