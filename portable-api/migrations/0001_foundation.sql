-- Existing schema ownership was set by the dedicated database administrator.
-- Later roadmap changes add their own domain tables and explicit runtime grants.
COMMENT ON SCHEMA whispr_app IS 'Whispr portable API application schema';
GRANT SELECT ON TABLE whispr_meta.schema_migrations TO whispr_runtime;
