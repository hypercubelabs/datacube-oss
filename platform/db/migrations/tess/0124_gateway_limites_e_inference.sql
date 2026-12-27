-- DAT-248 (SRV-06/SRV-07): AI serving endpoint gateway. (1) Rate limit counter per minute (called and tokens), by endpoint and per user, in fixed window:
-- one line per window; the router increases with INSERT ... ON CONFLICT UPDATE conditioned to the limit, so competing instances serialize on the line.
-- (2) Endpoint table inference: request and reply (cut in 8000 characters and without secrets) of bem-sucedidas calls, reads as system.ai.inference_payload.
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.gateway_rate_windows (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,endpoint_id fundacao.identifier NOT NULL,
 subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 256),
 window_start timestamptz NOT NULL,
 calls bigint NOT NULL DEFAULT 0 CHECK(calls>=0),
 tokens bigint NOT NULL DEFAULT 0 CHECK(tokens>=0),
 PRIMARY KEY(tenant_id,workspace_id,endpoint_id,subject,window_start)
);
ALTER TABLE tess.gateway_rate_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.gateway_rate_windows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.gateway_rate_windows USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE,DELETE ON tess.gateway_rate_windows TO datacube_app;

CREATE TABLE tess.inference_payload (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,record_id fundacao.identifier NOT NULL,
 endpoint_id fundacao.identifier NOT NULL,model_id fundacao.identifier NOT NULL,requester_id fundacao.identifier NOT NULL,
 request_time timestamptz NOT NULL DEFAULT clock_timestamp(),
 request text NOT NULL CHECK(length(request)<=8100),
 response text NOT NULL CHECK(length(response)<=8100),
 request_truncated boolean NOT NULL,response_truncated boolean NOT NULL,
 input_tokens bigint CHECK(input_tokens IS NULL OR input_tokens>=0),output_tokens bigint CHECK(output_tokens IS NULL OR output_tokens>=0),
 latency_millis integer NOT NULL CHECK(latency_millis>=0),
 PRIMARY KEY(tenant_id,workspace_id,record_id)
);
CREATE INDEX inference_payload_recent ON tess.inference_payload(tenant_id,workspace_id,endpoint_id,request_time DESC);
ALTER TABLE tess.inference_payload ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.inference_payload FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.inference_payload USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,DELETE ON tess.inference_payload TO datacube_app;
RESET ROLE;
