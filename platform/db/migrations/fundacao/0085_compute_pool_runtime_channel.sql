-- Management changes the engine of the warehouse stopped in the same review that changes the channel.
SET LOCAL ROLE fundacao_owner;
GRANT UPDATE(engine_id) ON fundacao.compute_pools TO datacube_app;
RESET ROLE;
