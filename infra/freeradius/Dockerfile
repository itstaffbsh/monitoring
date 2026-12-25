FROM freeradius/freeradius-server:latest-alpine

# Image freeradius-server:latest-alpine menyertakan /opt/lib/rlm_sql_postgresql.so
# namun belum menyertakan runtime shared library libpq.so.5.
RUN apk add --no-cache libpq
