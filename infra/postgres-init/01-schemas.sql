-- =============================================================================
-- NexusCore — PostgreSQL instance bootstrap (docs/DATABASE.md §9.3, ADR-0013)
--
-- Creates the per-service schemas and the four roles:
--   nexus_migrator_core     DDL on schema core     (runs core Prisma migrations)
--   nexus_migrator_billing  DDL on schema billing  (runs billing Prisma migrations)
--   nexus_core              DML on core tables only    (core-api, worker core jobs)
--   nexus_billing           DML on billing tables only (billing-service, worker billing jobs)
--
-- Run with psql against the `nexuscore` database as a superuser. In Docker Compose it is
-- mounted into /docker-entrypoint-initdb.d and runs once on an empty data volume.
-- Role passwords are read from the environment (psql \getenv, PostgreSQL >= 15 client):
--   NEXUS_MIGRATOR_CORE_DB_PASSWORD, NEXUS_MIGRATOR_BILLING_DB_PASSWORD,
--   NEXUS_CORE_DB_PASSWORD, NEXUS_BILLING_DB_PASSWORD
-- A missing variable aborts the script (psql leaves :'var' unexpanded -> syntax error).
-- The script is idempotent: re-running it only re-applies grants and passwords.
-- =============================================================================

\set ON_ERROR_STOP on

\getenv migrator_core_pw NEXUS_MIGRATOR_CORE_DB_PASSWORD
\getenv migrator_billing_pw NEXUS_MIGRATOR_BILLING_DB_PASSWORD
\getenv core_pw NEXUS_CORE_DB_PASSWORD
\getenv billing_pw NEXUS_BILLING_DB_PASSWORD

-- ---------------------------------------------------------------------------
-- Roles (create if missing, then (re)set password)
-- ---------------------------------------------------------------------------
SELECT format('CREATE ROLE %I LOGIN', r)
FROM unnest(ARRAY['nexus_migrator_core', 'nexus_migrator_billing', 'nexus_core', 'nexus_billing']) AS r
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
\gexec

ALTER ROLE nexus_migrator_core    LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD :'migrator_core_pw';
ALTER ROLE nexus_migrator_billing LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD :'migrator_billing_pw';
ALTER ROLE nexus_core             LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD :'core_pw';
ALTER ROLE nexus_billing          LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD :'billing_pw';

-- ---------------------------------------------------------------------------
-- Schemas (owned by the superuser; migrators get full rights inside their schema only)
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS core;
CREATE SCHEMA IF NOT EXISTS billing;

-- Lock down defaults: nobody gets anything on these schemas or `public` implicitly.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA core FROM PUBLIC;
REVOKE ALL ON SCHEMA billing FROM PUBLIC;

GRANT ALL ON SCHEMA core TO nexus_migrator_core;
GRANT ALL ON SCHEMA billing TO nexus_migrator_billing;

GRANT USAGE ON SCHEMA core TO nexus_core;
GRANT USAGE ON SCHEMA billing TO nexus_billing;

-- Runtime roles get DML (no DDL, no TRUNCATE) on every table the migrator creates.
ALTER DEFAULT PRIVILEGES FOR ROLE nexus_migrator_core IN SCHEMA core
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nexus_core;
ALTER DEFAULT PRIVILEGES FOR ROLE nexus_migrator_core IN SCHEMA core
  GRANT USAGE, SELECT ON SEQUENCES TO nexus_core;
ALTER DEFAULT PRIVILEGES FOR ROLE nexus_migrator_billing IN SCHEMA billing
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nexus_billing;
ALTER DEFAULT PRIVILEGES FOR ROLE nexus_migrator_billing IN SCHEMA billing
  GRANT USAGE, SELECT ON SEQUENCES TO nexus_billing;

-- Re-runs after migrations: also cover objects that already exist.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA core TO nexus_core;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core TO nexus_core;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA billing TO nexus_billing;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA billing TO nexus_billing;

-- Each role resolves unqualified names in its own schema only.
ALTER ROLE nexus_migrator_core    SET search_path = core;
ALTER ROLE nexus_core             SET search_path = core;
ALTER ROLE nexus_migrator_billing SET search_path = billing;
ALTER ROLE nexus_billing          SET search_path = billing;
