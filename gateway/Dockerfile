# Stage 1: Build React Frontend
FROM node:20-slim AS frontend-builder

WORKDIR /frontend
COPY frontend/package*.json ./
RUN npm install

COPY frontend/ ./
RUN npm run build

# Stage 2: Hardened Nginx HTTPS Gateway
FROM nginx:1.27-alpine

# Restrict envsubst to ONLY our gateway secret variables (preserve Nginx $vars)
ENV NGINX_ENVSUBST_FILTER="^(INTERNAL_API_KEY|GATEWAY_SECRET)$"

RUN rm -f /etc/nginx/conf.d/default.conf \
  && mkdir -p /etc/nginx/snippets /etc/nginx/certs /var/log/nginx

COPY gateway/nginx.conf /etc/nginx/nginx.conf
COPY gateway/snippets/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY gateway/snippets/protected-proxy.conf.template /etc/nginx/templates/protected-proxy.conf.template
COPY gateway/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=frontend-builder /frontend/dist /usr/share/nginx/html

EXPOSE 80 443
