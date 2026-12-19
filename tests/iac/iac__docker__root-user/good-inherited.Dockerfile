FROM node:22-alpine AS base
USER 1000:1000

FROM base
CMD ["node", "index.js"]
