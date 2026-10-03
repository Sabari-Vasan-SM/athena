FROM node:22-alpine AS build
WORKDIR /app
RUN npm ci
USER node

# ruleid: iac/docker/root-user
FROM node:22-alpine
COPY --from=build /app /app
CMD ["node", "/app/index.js"]
