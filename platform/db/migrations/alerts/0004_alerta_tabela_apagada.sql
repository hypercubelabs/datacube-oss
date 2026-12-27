-- DAT-55: alert whose table has been deleted (DROP TABLE) continues to exist and fails with table_not_found until the table is restored (UNDROP).
SET LOCAL ROLE acoes_owner;
ALTER TABLE acoes.alert_history DROP CONSTRAINT alert_history_error_code_check;
ALTER TABLE acoes.alert_history ADD CONSTRAINT alert_history_error_code_check
  CHECK (error_code IN ('access_denied', 'query_failed', 'invalid_result', 'dependency_unavailable', 'evaluation_expired', 'query_in_trash', 'table_not_found'));
RESET ROLE;
