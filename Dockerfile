FROM node:24-alpine

WORKDIR /app

COPY package.json package-lock.json ./

RUN npm ci --no-audit --no-fund

COPY . ./

RUN npm run build && mkdir /config /pgns && chown node:node /config /pgns

# Volumes from an image that ran as root need this once: chown -R 1000:1000 <volume>. The app writes to both.
USER node

VOLUME /config
VOLUME /pgns

# The admin panel stays off (503) until TLCV_PASSWORD is set.
ENV LOG_LEVEL=info \
    PGNS_DIR=/pgns \
    CONFIG_DIR=/config

EXPOSE 8080
CMD ["npm", "start"]
