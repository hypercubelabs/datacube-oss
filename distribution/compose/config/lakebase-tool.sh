#!/bin/bash
# Dependency Datacube Managed Database: root only in tools; API receives another role without SUPERUSER.
# Backup: Logical data in the package, roles/verifiers only in the private key file. Never copy PGDATA.
lb_die() { printf 'datacube: %s\n' "$*" >&2; exit 1; }
lb_name() { [[ "$1" =~ ^lb_[0-9a-f]{16}(_b_[0-9a-f]{12})?$ ]] || lb_die 'identificador físico Datacube Database inválido'; }
lb_bool() { case "$1" in t) printf true ;; f) printf false ;; *) lb_die 'estado booleano Datacube Database inválido' ;; esac; }
lb_psql() {
  PGPASSWORD="$(cat /run/secrets/lakebase_superuser_password)" PGHOST=lakebase PGPORT=5432 PGUSER=postgres PGAPPNAME=datacube-lakebase-backup \
    psql -X -v ON_ERROR_STOP=1 -v VERBOSITY=terse -At -F '|' -d postgres "$@"
}
lb_dump() {
  PGPASSWORD="$(cat /run/secrets/lakebase_superuser_password)" PGHOST=lakebase PGPORT=5432 PGUSER=postgres PGAPPNAME=datacube-lakebase-backup "$@"
}
lakebase_reopen() {
  local exists rows database allowed connections failed=0
  exists=$(lb_psql -c "SELECT coalesce(to_regclass('public.datacube_backup_barrier')::text,'')") || return 1
  [ -n "$exists" ] || return 0
  rows=$(lb_psql -c 'SELECT database_name,allow_connections,connection_limit FROM public.datacube_backup_barrier ORDER BY database_name') || return 1
  while IFS='|' read -r database allowed connections; do
    [ -n "$database" ] || continue
    lb_name "$database"
    [[ "$allowed" =~ ^(t|f)$ && "$connections" =~ ^-?[0-9]+$ ]] || return 1
    if lb_psql -c "ALTER DATABASE \"$database\" ALLOW_CONNECTIONS $(lb_bool "$allowed") CONNECTION LIMIT $connections; DELETE FROM public.datacube_backup_barrier WHERE database_name='$database'" >/dev/null 2>&1; then :; else failed=1; fi
  done <<< "$rows"
  return "$failed"
}
lakebase_bootstrap() {
  # Preparation output does not contain SQL or secret variable, including if psql fails.
  lb_psql -v admin_password="$(cat /run/secrets/lakebase_admin_password)" -v pitr_password="$(cat /run/secrets/lakebase_pitr_password)" -v loader_password="$(cat /run/secrets/lakebase_pitr_loader_password)" -v cdf_password="$(cat /run/secrets/lakebase_cdf_password)" <<'SQL' >/dev/null 2>&1 || lb_die 'preparo do administrador Datacube Database recusado; nenhuma credencial foi exibida'
SELECT format('CREATE ROLE datacube_lakebase LOGIN NOSUPERUSER CREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 8 PASSWORD %L', :'admin_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='datacube_lakebase')\gexec
ALTER ROLE datacube_lakebase LOGIN NOSUPERUSER CREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 8;
GRANT pg_signal_backend TO datacube_lakebase;
-- DAT-324: nome sem schema nunca resolve por um schema que o cliente controla, mesmo numa conexão que esqueça a opção; e papel de pessoa ou de projeto
-- não entra nos bancos de sistema (o hba aceita qualquer papel; o CONNECT padrão é do PUBLIC).
ALTER ROLE datacube_lakebase SET search_path = pg_catalog, pg_temp;
REVOKE CONNECT, TEMPORARY ON DATABASE postgres, template1 FROM PUBLIC;
GRANT CONNECT ON DATABASE postgres TO datacube_lakebase;
-- Papel do base backup (PITR, DAT-248): só REPLICATION; entra pelo socket Unix compartilhado com o sidecar, com a senha do segredo.
SELECT 'CREATE ROLE datacube_pitr LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 2'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='datacube_pitr')\gexec
ALTER ROLE datacube_pitr LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 2;
SELECT format('ALTER ROLE datacube_pitr PASSWORD %L', :'pitr_password')\gexec
-- Papel da carga da restauração no tempo: sem superuser, sem CREATEDB/CREATEROLE/REPLICATION; o hba só o deixa entrar pelo socket em bancos lb_*_b_*,
-- e a API só o torna membro do dono do projeto (e dá CONNECT no banco novo) durante o job.
SELECT 'CREATE ROLE datacube_pitr_loader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='datacube_pitr_loader')\gexec
ALTER ROLE datacube_pitr_loader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2;
SELECT format('ALTER ROLE datacube_pitr_loader PASSWORD %L', :'loader_password')\gexec
-- Papel do Datacube Database CDF (DAT-248): lê slots de replicação lógica por SQL. REPLICATION (exigido por pg_create_logical_replication_slot e pg_logical_slot_get_changes),
-- sem superuser e sem criar bancos ou papéis; o hba só o deixa entrar por TCP, em bancos lb_*. Cada slot só lê o banco em que foi criado.
SELECT 'CREATE ROLE datacube_cdf LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 6'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='datacube_cdf')\gexec
ALTER ROLE datacube_cdf LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 6;
SELECT format('ALTER ROLE datacube_cdf PASSWORD %L', :'cdf_password')\gexec
-- BEGIN LAKEBASE CONNECTION ACTIVITY
BEGIN;
CREATE SCHEMA IF NOT EXISTS datacube_lakebase_observability AUTHORIZATION postgres;
ALTER SCHEMA datacube_lakebase_observability OWNER TO postgres;
REVOKE ALL ON SCHEMA datacube_lakebase_observability FROM PUBLIC, datacube_lakebase;
GRANT USAGE ON SCHEMA datacube_lakebase_observability TO datacube_lakebase;
CREATE OR REPLACE FUNCTION datacube_lakebase_observability.connection_activity(project_database name)
RETURNS TABLE (
  "observedAt" timestamptz, total integer, active integer, idle integer,
  "idleInTransaction" integer, unclassified integer, "databaseLimit" integer
)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $activity$
  SELECT clock_timestamp(),
    count(a.pid)::int,
    (count(a.pid) FILTER (WHERE a.state='active'))::int,
    (count(a.pid) FILTER (WHERE a.state='idle'))::int,
    (count(a.pid) FILTER (WHERE a.state IN ('idle in transaction','idle in transaction (aborted)')))::int,
    (count(a.pid) FILTER (WHERE coalesce(a.state,'') NOT IN ('active','idle','idle in transaction','idle in transaction (aborted)')))::int,
    CASE WHEN d.datconnlimit>=0 THEN d.datconnlimit END
  FROM pg_catalog.pg_database d
  LEFT JOIN pg_catalog.pg_stat_activity a ON a.datid=d.oid AND a.backend_type='client backend' AND a.pid<>pg_catalog.pg_backend_pid()
  WHERE d.datname=project_database AND d.datname ~ '^lb_[0-9a-f]{16}$'
    AND d.datdba=pg_catalog.to_regrole(session_user)
  GROUP BY d.datconnlimit;
$activity$;
ALTER FUNCTION datacube_lakebase_observability.connection_activity(name) OWNER TO postgres;
REVOKE ALL ON FUNCTION datacube_lakebase_observability.connection_activity(name) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION datacube_lakebase_observability.connection_activity(name) TO datacube_lakebase;
COMMIT;
-- END LAKEBASE CONNECTION ACTIVITY
SQL
  # PostgreSQL only reloads pg_hba.conf (Compose mount) with reload, and Compose does not recreate the container when only the contents of the file change:
  # An existing installation would follow the old rules. Before reloading, check the file (pg_hba_file_rules reads the disk): with syntax error,
  # refuses with the line instead of reloading a broken hba (which PostgreSQL would ignore, keeping the old one, without warning anyone).
  local hba_errors
  hba_errors=$(lb_psql -c "SELECT coalesce(string_agg(format('linha %s: %s', line_number, error), '; '), '') FROM pg_hba_file_rules WHERE error IS NOT NULL" 2>/dev/null) \
    || lb_die 'não foi possível conferir o pg_hba.conf do Datacube Database; nada foi recarregado'
  [ -z "$hba_errors" ] || lb_die "pg_hba.conf do Datacube Database com erro ($hba_errors); nada foi recarregado"
  lb_psql -c 'SELECT pg_reload_conf()' >/dev/null 2>&1 || lb_die 'não foi possível recarregar a configuração do Datacube Database (pg_reload_conf)'
  PGPASSWORD="$(cat /run/secrets/lakebase_admin_password)" PGHOST=lakebase PGPORT=5432 PGUSER=datacube_lakebase \
    psql -X -v ON_ERROR_STOP=1 -At -d postgres -c 'SELECT 1' >/dev/null 2>&1 || lb_die 'identidade administrativa Datacube Database divergente; preserve as chaves originais'
  lakebase_reopen || lb_die 'Datacube Database tem barreira de backup pendente; a API não será iniciada'
}
# Register Datacube Database: projects and, from migration 0071, branches. Backup runs before migration of an update and restoration can
# receive a package prior to it: without the branch table, read only projects (with the computer status when requested).
lb_registry() {
  local with_state=$1 has project branch
  has=$(query datacube "SELECT to_regclass('dados.lakebase_branches') IS NOT NULL") || return 1
  if [ "$with_state" = state ]; then
    project="SELECT physical AS name,CASE WHEN compute_state='ACTIVE' THEN 't' ELSE 'f' END AS state FROM dados.lakebase_projects"
    branch="SELECT database,CASE WHEN compute_state='ACTIVE' THEN 't' ELSE 'f' END FROM dados.lakebase_branches"
    [ "$has" = t ] || { query datacube "SELECT name,state FROM ($project) x ORDER BY name COLLATE \"C\""; return; }
    query datacube "SELECT name,state FROM ($project UNION ALL $branch) x ORDER BY name COLLATE \"C\""
  else
    [ "$has" = t ] || { query datacube 'SELECT name FROM (SELECT physical AS name FROM dados.lakebase_projects) x ORDER BY name COLLATE "C"'; return; }
    query datacube 'SELECT name FROM (SELECT physical AS name FROM dados.lakebase_projects UNION ALL SELECT database FROM dados.lakebase_branches) x ORDER BY name COLLATE "C"'
  fi
}
lakebase_backup() {
  local kept out=$1 private=$2 core physical actual database expected allowed connections current deadline clients stage timeout=${DATACUBE_BARRIER_TIMEOUT:-60}
  [[ "$timeout" =~ ^[0-9]{1,6}$ ]] || lb_die 'prazo da barreira Datacube Database inválido'
  core=$(lb_registry state) || lb_die 'não foi possível ler o cadastro Datacube Database'
  if [ "${DATACUBE_LAKEBASE_MANAGED:-off}" != on ]; then
    [ -z "$core" ] || lb_die 'backup recusado: há projetos Datacube Database sem a dependência gerenciada configurada'
    return 0
  fi
  lakebase_reopen || lb_die 'não foi possível recuperar a barreira Datacube Database anterior'
  physical=$(printf '%s\n' "$core" | cut -d '|' -f1 | sed '/^$/d')
  while IFS= read -r database; do [ -z "$database" ] || lb_name "$database"; done <<< "$physical"
  actual=$(lb_psql -c "SELECT datname FROM pg_database WHERE NOT datistemplate AND datname<>'postgres' ORDER BY datname COLLATE \"C\"") || lb_die 'não foi possível conferir os bancos Datacube Database'
  # Orphan branch database (copy remaining of a failure) whose project is in the register is ignored, with warning. Any other divergence refuses.
  kept=
  while IFS= read -r database; do
    [ -n "$database" ] || continue
    if grep -Fxq -- "$database" <<< "$physical"; then kept+="$database"$'\n'
    elif [[ "$database" =~ ^(lb_[0-9a-f]{16})_b_[0-9a-f]{12}$ ]] && grep -Fxq -- "${BASH_REMATCH[1]}" <<< "$physical"; then printf 'aviso: banco de branch órfão ignorado: %s\n' "$database" >&2
    else kept+="$database"$'\n'
    fi
  done <<< "$actual"
  actual=$(printf '%s' "$kept" | sed '/^$/d')
  [ "$actual" = "$physical" ] || lb_die 'backup recusado: cadastro Datacube Database e bancos físicos divergentes'
  # Operational metadata of the external cluster, unique to the tool superuser; it is not product core/cadastro table.
  lb_psql -c 'CREATE TABLE IF NOT EXISTS public.datacube_backup_barrier(database_name text PRIMARY KEY,allow_connections boolean NOT NULL,connection_limit integer NOT NULL); ALTER TABLE public.datacube_backup_barrier ENABLE ROW LEVEL SECURITY; ALTER TABLE public.datacube_backup_barrier FORCE ROW LEVEL SECURITY; REVOKE ALL ON public.datacube_backup_barrier FROM PUBLIC,datacube_lakebase' >/dev/null || lb_die 'não foi possível preparar a barreira Datacube Database'
  stage=$out/lakebase-stage
  mkdir -m 0700 "$stage"
  : > "$stage/metadata.tsv"
  LB_BARRIER_ACTIVE=1
  while IFS='|' read -r database expected; do
    [ -n "$database" ] || continue
    current=$(lb_psql -c "SELECT datallowconn,datconnlimit FROM pg_database WHERE datname='$database'") || lb_die 'não foi possível ler o estado Datacube Database'
    IFS='|' read -r allowed connections <<< "$current"
    [[ "$allowed" =~ ^(t|f)$ && "$connections" =~ ^-?[0-9]+$ && "$allowed" = "$expected" ]] || lb_die 'backup recusado: estado Datacube Database divergente'
    printf '%s|%s|%s\n' "$database" "$allowed" "$connections" >> "$stage/metadata.tsv"
    # Durable guard before change: rede/processo failure cannot leave the database permanently closed.
    lb_psql -c "INSERT INTO public.datacube_backup_barrier VALUES('$database',$(lb_bool "$allowed"),$connections) ON CONFLICT DO NOTHING; ALTER DATABASE \"$database\" CONNECTION LIMIT 0" >/dev/null || lb_die 'não foi possível fechar novas conexões Datacube Database'
  done <<< "$core"
  LB_BARRIER_ACTIVE=1
  deadline=$((SECONDS + 10#$timeout))
  while :; do
    clients=$(lb_psql -c "SELECT count(*) FROM pg_stat_activity WHERE datname ~ '^lb_[0-9a-f]{16}(_b_[0-9a-f]{12})?$' AND backend_type='client backend'") || lb_die 'não foi possível conferir conexões Datacube Database'
    [ "$clients" != 0 ] || break
    [ "$SECONDS" -lt "$deadline" ] || lb_die 'backup recusado: conexões Datacube Database ainda abertas; encerre os clientes e tente novamente. Nenhuma sessão foi forçada.'
    sleep 1
  done
  while IFS= read -r database; do
    [ -n "$database" ] || continue
    # Suspended are temporarily accessible only to the dump superuser; CONNECTION LIMIT 0 rejects API/pessoas's roles.
    lb_psql -c "ALTER DATABASE \"$database\" ALLOW_CONNECTIONS true" >/dev/null || lb_die 'não foi possível preparar leitura de banco Datacube Database suspenso'
    lb_dump pg_dump --format=custom --compress=6 --create --no-sync --dbname="$database" --file="$stage/$database.dump" || lb_die 'dump lógico Datacube Database falhou'
  done <<< "$physical"
  mkdir -p "$private/secrets"
  (umask 077; lb_dump pg_dumpall --globals-only > "$private/secrets/lakebase_globals.sql") || lb_die 'cópia privada de papéis Datacube Database falhou'
  tar --numeric-owner --sort=name -C "$stage" -cf "$out/lakebase-databases.tar" . || lb_die 'empacotamento lógico Datacube Database falhou'
  lakebase_reopen || lb_die 'a cópia foi recusada: conexões Datacube Database não foram restauradas'
  LB_BARRIER_ACTIVE=0
  rm -rf -- "$stage"
}
lakebase_restore() {
  local backup=$1 archive=$1/lakebase-databases.tar temporary=${TMPDIR:-/tmp} listing database allowed connections expected actual extra
  local private=$temporary/lakebase-globals.sql metadata=$temporary/lakebase-metadata.tsv entries=$temporary/lakebase-list
  [ -f "$archive" ] || {
    [ "${DATACUBE_LAKEBASE_MANAGED:-off}" != on ] || lb_die 'pacote sem componente Datacube Database gerenciado'
    return 0
  }
  [ "${DATACUBE_LAKEBASE_MANAGED:-off}" = on ] || lb_die 'configuração Datacube Database ausente para este pacote'
  grep -Fq '"id":"postgres-lakebase","kind":"lakebase-dumps","file":"lakebase-databases.tar"' "$backup/manifest.json" || lb_die 'componente Datacube Database ausente do manifesto'
  tar -tf "$archive" > "$entries"
  listing=$(cat "$entries")
  [ -n "$listing" ] && [ "$(sort "$entries" | uniq -d | wc -l)" -eq 0 ] || lb_die 'arquivo Datacube Database vazio ou duplicado'
  while IFS= read -r entry; do [[ "$entry" =~ ^\./$|^\./metadata.tsv$|^\./lb_[0-9a-f]{16}(_b_[0-9a-f]{12})?\.dump$ ]] || lb_die 'arquivo Datacube Database fora do formato'; done <<< "$listing"
  if tar -tvf "$archive" | cut -c1 | grep -E '^[^-d]' >/dev/null; then lb_die 'arquivo Datacube Database contém link ou dispositivo'; fi
  [ "$(grep -c '^\./metadata.tsv$' "$entries")" = 1 ] || lb_die 'metadados Datacube Database ausentes'
  tar -xOf "$archive" ./metadata.tsv > "$metadata"
  expected=$(lb_registry names) || lb_die 'cadastro restaurado Datacube Database indisponível'
  actual=$(cut -d '|' -f1 "$metadata" | LC_ALL=C sort)
  [ "$actual" = "$expected" ] || lb_die 'dados Datacube Database não correspondem ao cadastro restaurado'
  [ "$(grep -c '\.dump$' "$entries")" -eq "$(sed '/^$/d' "$metadata" | wc -l)" ] || lb_die 'quantidade de bancos Datacube Database divergente'
  while IFS='|' read -r database allowed connections extra; do
    [ -n "$database" ] || continue
    lb_name "$database"
    [[ "$allowed" =~ ^(t|f)$ && "$connections" =~ ^-?[0-9]+$ && -z "$extra" ]] || lb_die 'estado Datacube Database inválido no pacote'
    grep -Fqx "./$database.dump" "$entries" || lb_die 'dump Datacube Database ausente'
  done < "$metadata"
  [ "$(tar -tf /keys-in/keys.tar | grep -Fxc 'secrets/lakebase_globals.sql')" = 1 ] || lb_die 'papéis privados Datacube Database ausentes ou duplicados'
  (umask 077; tar -xOf /keys-in/keys.tar secrets/lakebase_globals.sql > "$private") || lb_die 'papéis privados Datacube Database ausentes'
  # New Cluster already contains postgres. The other roles are only created by private file before databases.
  sed '/^CREATE ROLE postgres;$/d' "$private" | lb_psql >/dev/null 2>&1 || lb_die 'restauração privada de papéis Datacube Database recusada'
  while IFS='|' read -r database allowed connections; do
    [ -n "$database" ] || continue
    tar -xOf "$archive" "./$database.dump" | lb_dump pg_restore --create --exit-on-error --dbname=postgres >/dev/null 2>&1 || lb_die 'restauração de banco Datacube Database recusada'
    lb_psql -c "ALTER DATABASE \"$database\" ALLOW_CONNECTIONS $(lb_bool "$allowed") CONNECTION LIMIT $connections" >/dev/null || lb_die 'não foi possível restaurar o estado Datacube Database'
  done < "$metadata"
  # The forwarder only opens after the general gate of restare; there is no port published in PostgreSQL.
  rm -f -- "$private" "$metadata" "$entries"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -euo pipefail
  case "${1:-}" in bootstrap) lakebase_bootstrap ;; reopen) lakebase_reopen ;; *) lb_die 'operação Datacube Database desconhecida' ;; esac
fi
