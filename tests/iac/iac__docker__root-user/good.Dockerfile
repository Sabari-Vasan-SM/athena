FROM node:22-alpine AS build
USER root
RUN npm ci

FROM node:22-alpine
COPY --from=build /app /app
USER node
CMD ["node", "/app/index.js"]
