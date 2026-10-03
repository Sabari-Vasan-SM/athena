FROM node:22-alpine
# ruleid: iac/docker/secret-in-env
ENV DB_PASSWORD=fixturesecret-pw-1
# ruleid: iac/docker/secret-in-env
ENV NODE_ENV=production API_KEY="fixturesecret key 2"
# ruleid: iac/docker/secret-in-env
ARG GITHUB_TOKEN=fixturesecret-tok-3
# ruleid: iac/docker/secret-in-env
ENV STRIPE_SECRET fixturesecret value 4
ENV LOG_LEVEL=info \
# ruleid: iac/docker/secret-in-env
    clientSecret=fixturesecret-cs-5
USER node
