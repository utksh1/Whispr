# Caddy with the per-IP rate limiter module, pinned to a reviewed commit (it sees every request).
FROM caddy:2.10-builder AS build
RUN xcaddy build --with github.com/mholt/caddy-ratelimit@5625512f24f6f59d6f64fb3aafe5eecff0b286db

FROM caddy:2.10
COPY --from=build /usr/bin/caddy /usr/bin/caddy
