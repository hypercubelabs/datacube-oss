-- DAT-55: alert whose query is in Recycle Bin continues to exist and fails with query_in_trash until the query is restored.
SET LOCAL ROLE acoes_owner;
ALTER TABLE acoes.alert_history DROP CONSTRAINT alert_history_error_code_check;
ALTER TABLE acoes.alert_history ADD CONSTRAINT alert_history_error_code_check
  CHECK (error_code IN ('access_denied', 'query_failed', 'invalid_result', 'dependency_unavailable', 'evaluation_expired', 'query_in_trash'));
RESET ROLE;
