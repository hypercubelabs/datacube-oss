-- DAT-244: When a workspace permission changes between sending and reading the query, the same evaluation executes again and then points to the new run.
SET LOCAL ROLE acoes_owner;
GRANT UPDATE (run_id) ON acoes.alert_history TO datacube_app;
RESET ROLE;
