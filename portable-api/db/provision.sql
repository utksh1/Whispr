\set ON_ERROR_STOP on

-- Create roles without credentials or login access. Set passwords through
-- psql \password, then enable login as a separate, explicit bootstrap step.
BEGIN;
CREATE ROLE whispr_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
CREATE ROLE whispr_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO whispr_migrator, whispr_runtime', current_database()) \gexec
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA whispr_meta AUTHORIZATION whispr_migrator;
CREATE SCHEMA whispr_app AUTHORIZATION whispr_migrator;
GRANT USAGE ON SCHEMA whispr_meta, whispr_app TO whispr_runtime;
COMMIT;
