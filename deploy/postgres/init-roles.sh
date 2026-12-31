#!/bin/sh
# Runs once, when the database volume is first created. Creates three separate roles:
#   bothsigned_owner   owns the tables and runs migrations
#   bothsigned_app     used by the API, always restricted by row-level security
#   bothsigned_worker  used by the worker, limited to the tables it processes
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v db="$BOTHSIGNED_DB" -v owner_pw="$BOTHSIGNED_OWNER_PASSWORD" \
  -v app_pw="$BOTHSIGNED_APP_PASSWORD" -v worker_pw="$BOTHSIGNED_WORKER_PASSWORD" <<'SQL'
CREATE ROLE bothsigned_owner  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'owner_pw';
CREATE ROLE bothsigned_app    LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'app_pw';
CREATE ROLE bothsigned_worker LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'worker_pw';
CREATE DATABASE :"db" OWNER bothsigned_owner;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO bothsigned_app, bothsigned_worker;
SQL
