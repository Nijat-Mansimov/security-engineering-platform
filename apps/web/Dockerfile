# syntax=docker/dockerfile:1
# SEP web frontend: static build served by unprivileged nginx.
# Configure at runtime with environment variables (see README); one image for every environment.

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.30.6-alpine AS runtime
# Pick up security fixes released after the base image was built; curl is not needed.
USER root
RUN apk upgrade --no-cache && apk del --no-cache curl
USER 101
# Templates are rendered by the image's envsubst entrypoint into /etc/nginx/conf.d.
COPY docker/templates/default.conf.template /etc/nginx/templates/default.conf.template
COPY docker/entrypoint/40-sep-config.sh /docker-entrypoint.d/40-sep-config.sh
COPY --from=build /app/dist /usr/share/nginx/html
ENV SEP_BACKEND_URL=http://api:3000 \
    SEP_OIDC_AUTHORITY=http://localhost:18080/realms/sep \
    SEP_OIDC_CLIENT_ID=sep-web \
    SEP_OIDC_SCOPE="openid profile email" \
    SEP_PUBLIC_URL="" \
    NGINX_ENVSUBST_FILTER="^SEP_"
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
