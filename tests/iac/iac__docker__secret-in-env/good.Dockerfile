FROM node:22-alpine
ARG NPM_TOKEN
ENV DB_PASSWORD=${DB_PASSWORD}
ENV API_KEY=$API_KEY
ENV DB_PASSWORD_FILE=/run/secrets/db_password
ENV TOKEN_TTL=3600 SECRET_NAME=app-secret
ENV PASSWORD_MIN_LENGTH=12 AUTH_TOKEN_HEADER=X-Auth-Token
ENV SESSION_SECRET=""
RUN --mount=type=secret,id=npm_token NPM_TOKEN=$(cat /run/secrets/npm_token) npm ci
USER node
