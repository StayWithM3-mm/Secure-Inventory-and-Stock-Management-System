#!/bin/bash
set -euo pipefail

# ==============================================================================
# PostgreSQL Per-Service Schema & Least-Privilege User Bootstrap
# Each microservice gets its own schema and dedicated PostgreSQL role.
# No service can read or modify another service's schema or tables.
# ==============================================================================

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  -- Lock down the default public schema
  REVOKE ALL ON SCHEMA public FROM PUBLIC;

  -- 1. Auth Service schema & user
  CREATE USER auth_user WITH PASSWORD '${AUTH_DB_PASSWORD}';
  CREATE SCHEMA auth AUTHORIZATION auth_user;
  REVOKE ALL ON SCHEMA auth FROM PUBLIC;
  GRANT ALL ON SCHEMA auth TO auth_user;
  ALTER ROLE auth_user SET search_path TO auth;

  -- 2. User Service schema & user
  CREATE USER users_user WITH PASSWORD '${USERS_DB_PASSWORD}';
  CREATE SCHEMA users AUTHORIZATION users_user;
  REVOKE ALL ON SCHEMA users FROM PUBLIC;
  GRANT ALL ON SCHEMA users TO users_user;
  ALTER ROLE users_user SET search_path TO users;

  -- 3. Inventory Service schema & user
  CREATE USER inventory_user WITH PASSWORD '${INVENTORY_DB_PASSWORD}';
  CREATE SCHEMA inventory AUTHORIZATION inventory_user;
  REVOKE ALL ON SCHEMA inventory FROM PUBLIC;
  GRANT ALL ON SCHEMA inventory TO inventory_user;
  ALTER ROLE inventory_user SET search_path TO inventory;

  -- 4. File Service schema & user
  CREATE USER files_user WITH PASSWORD '${FILES_DB_PASSWORD}';
  CREATE SCHEMA files AUTHORIZATION files_user;
  REVOKE ALL ON SCHEMA files FROM PUBLIC;
  GRANT ALL ON SCHEMA files TO files_user;
  ALTER ROLE files_user SET search_path TO files;

  -- 5. Audit Service schema & user
  CREATE USER audit_user WITH PASSWORD '${AUDIT_DB_PASSWORD}';
  CREATE SCHEMA audit AUTHORIZATION audit_user;
  REVOKE ALL ON SCHEMA audit FROM PUBLIC;
  GRANT ALL ON SCHEMA audit TO audit_user;
  ALTER ROLE audit_user SET search_path TO audit;

  -- Create append-only enforcement function for audit.events
  CREATE OR REPLACE FUNCTION audit.prevent_audit_mutation()
  RETURNS trigger AS \$\$
  BEGIN
    RAISE EXCEPTION 'Audit logs are append-only and cannot be modified or deleted';
  END;
  \$\$ LANGUAGE plpgsql;
EOSQL

echo "Successfully initialized 5 isolated schemas and least-privilege database users."
