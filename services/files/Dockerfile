FROM node:20-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY prisma ./prisma
RUN npx prisma generate

COPY src ./src
COPY entrypoint.sh ./entrypoint.sh
RUN mkdir -p /var/app-uploads \
  && chmod +x ./entrypoint.sh \
  && chown -R node:node /app /var/app-uploads

USER node

EXPOSE 3004
CMD ["./entrypoint.sh"]
