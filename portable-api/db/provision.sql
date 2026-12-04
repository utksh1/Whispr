\set ON_ERROR_STOP on
\getenv migration_password DB_MIGRATOR_PASSWORD
\getenv runtime_password DB_RUNTIME_PASSWORD

BEGIN;
-- Reject blank, too-short, or shared credentials before creating either role.
SELECT 1 / CASE WHEN octet_length(:'migration_password') >= 16
    AND octet_length(:'runtime_password') >= 16
    AND :'migration_password' <> :'runtime_password' THEN 1 ELSE 0 END;
CREATE ROLE whispr_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT PASSWORD :'migration_password';
CREATE ROLE whispr_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT PASSWORD :'runtime_password';
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO whispr_migrator, whispr_runtime', current_database()) \gexec
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA whispr_meta AUTHORIZATION whispr_migrator;
CREATE SCHEMA whispr_app AUTHORIZATION whispr_migrator;
GRANT USAGE ON SCHEMA whispr_meta, whispr_app TO whispr_runtime;
COMMIT;
