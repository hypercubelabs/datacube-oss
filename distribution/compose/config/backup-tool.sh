#!/bin/bash
# Datacube backup and restore tool (DAT-35). DENTRO wheel from a transitory PostgreSQL image container (which already brings
# pg_dump, pg_restore, tar and sha256sum), by the Compose `backup` and `restore` services (profile tools).
# The host CLI handles backup, restore and ledger export by pausing writes, invoking the appropriate tool and restarting services.
#
#   pg_dump backup of the databases (datacube and polaris), FRIA copy of SeaweedFS and Polaris state, installation config, ledger
#                   exclusion exported to the volume outside of backup, manifest with hashes and CHAVES file apart
#   ledger-export only exports the delete ledger (file only grows; divergence is refused) and saves the export date; with
#                   DATACUBE_LEDGER_OUT_NAME also leaves a copy (and .meta.json) in the host's /ledger-out folder, to store with the keys
#   verify checks the hashes of the package (and if the key file was mounted, it belongs to this manifesto)
#   restore-db roles, database and polaris database from the package (installation RESTAURADA, empty database)
#   restore-volumes SeaweedFS, Polaris status and publisher's credentials in the VAZIOS volumes of the restored installation
#   ledger-load puts an exported ledger file (ledger-export --out) in the empty volume of the restored installation
#   ledger-copy copies the checked delete ledger for the restored installation volume (after the traffic opens)
#   report-export takes the gate volume reconciliation report to the host folder
#
# CHAVES (install secret) never enter the data package: go to a `<backup>.keys.tar` file in a separate folder. The passwords
# for PostgreSQL roles are also out (pg_dumpall --no-role-passwords): bootstrap remakes them from the keys.
# Consistency: CLI stopped the API (and any writer) and waited for the end of the transactions and the snapshot commits before calling `backup`, and
# stopped the Polaris and SeaweedFS (cold copy). pg_dump and the copy of the volumes see, therefore, the same instant.
set -euo pipefail

export PGHOST=postgres PGPORT=5432 PGUSER=postgres
PGPASSWORD=$(cat /run/secrets/pg_superuser_password)
export PGPASSWORD
if [ -f /opt/lakebase-tool.sh ]; then . /opt/lakebase-tool.sh; fi

say() { printf '%s\n' "$*"; }
die() { printf 'backup: %s\n' "$1" >&2; exit "${2:-1}"; }

# Returns to the host user what the tool (root, networkless) created in the mounted folders. It only has effect on Linux (in Windows the bind is already the user).
give_back() { if [ -n "${DATACUBE_HOST_UID:-}" ]; then chown -R "${DATACUBE_HOST_UID}:${DATACUBE_HOST_GID:-${DATACUBE_HOST_UID}}" "$@" 2>/dev/null || true; fi; }

# --- SQL shared with the restoration (one test checks that SNAPSHOTS_SQL is the same text as platform/backup/src/restore.ts) --------

SNAPSHOTS_SQL=$(cat <<'SQL'
WITH latest AS (
  SELECT DISTINCT ON (tenant_id, workspace_id, dataset_id) tenant_id, workspace_id, dataset_id, snapshot_id, snapshot_digest
    FROM dados.datasets
   ORDER BY tenant_id, workspace_id, dataset_id, version_no DESC)
SELECT count(*)::int AS n,
       encode(sha256(convert_to(coalesce(string_agg(tenant_id || '|' || workspace_id || '|' || dataset_id || '|' || snapshot_id || '|' || snapshot_digest, E'\n' ORDER BY tenant_id COLLATE "C", workspace_id COLLATE "C", dataset_id COLLATE "C"), ''), 'UTF8')), 'hex') AS digest
  FROM latest
SQL
)

# A JSON line by deletion, in checkpoint order (the same format as platform/backup/src/ledger.ts reads).
LEDGER_SQL=$(cat <<'SQL'
SELECT json_build_object('checkpoint', checkpoint, 'ledgerId', ledger_id, 'tenantId', tenant_id, 'workspaceId', workspace_id, 'resourceKind', resource_kind,
                         'resourceId', resource_id, 'reason', reason, 'deletionRequestId', deletion_request_id,
                         'recordedAt', to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text
  FROM fundacao.deletion_ledger ORDER BY checkpoint
SQL
)

# Access that is now valid (persons, permissions, tokens, shares), on a JSON line next to the ledger (DAT-324): the rest of an old backup takes away what
# is not here. It is the same text as platform/backup/src/access-sql.ts.
ACCESS_SQL=$(cat <<'SQL'
CREATE OR REPLACE FUNCTION pg_temp.access_live(rel text, live text, fields text[]) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE result jsonb;
BEGIN
  IF to_regclass(rel) IS NULL THEN RETURN NULL; END IF;
  EXECUTE format('SELECT coalesce(jsonb_agg((SELECT jsonb_object_agg(k, s.j->k) FROM unnest($1) k)), ''[]'') FROM (SELECT to_jsonb(t) AS j FROM %s t) s WHERE %s', to_regclass(rel), live) INTO result USING fields;
  RETURN result;
END $f$;
SELECT jsonb_build_object('version', 1,
  'memberships', pg_temp.access_live('fundacao.memberships', $$j->>'state' = 'active'$$, ARRAY['tenant_id','workspace_id','subject_id','groups','expires_at']),
  'policies', pg_temp.access_live('fundacao.effective_policies', $$(j->>'policy_version')::int > 1$$, ARRAY['tenant_id','workspace_id','policy_id','policy_version','subject_kind','subject_id','resource_kind','resource_id','operations','allowed_columns','row_filter_digest','purpose','expires_at']),
  'revocations', pg_temp.access_live('fundacao.revocations', $$(j->>'expires_at')::timestamptz > now()$$, ARRAY['tenant_id','kind','reference_hash','subject_id','reason','revoked_at','expires_at']),
  'installationAdmins', pg_temp.access_live('fundacao.installation_admins', $$j->>'revoked_at' IS NULL$$, ARRAY['tenant_id','subject_id']),
  'marketplaceAdmins', pg_temp.access_live('fundacao.marketplace_admins', $$j->>'revoked_at' IS NULL$$, ARRAY['tenant_id','subject_id']),
  'invitations', pg_temp.access_live('fundacao.workspace_invitations', $$j->>'consumed_at' IS NULL AND (j->>'expires_at')::timestamptz > now()$$, ARRAY['tenant_id','workspace_id','invitation_id']),
  'bootstrapTokens', pg_temp.access_live('fundacao.bootstrap_tokens', $$j->>'used_at' IS NULL$$, ARRAY['tenant_id','token_id']),
  'credentials', pg_temp.access_live('aplicacoes.credentials', $$j->>'revoked_at' IS NULL$$, ARRAY['tenant_id','credential_id']),
  'groupNesting', pg_temp.access_live('dados.group_nesting', 'true', ARRAY['tenant_id','workspace_id','parent_group','child_group']),
  'markingMembers', pg_temp.access_live('dados.marking_members', 'true', ARRAY['tenant_id','workspace_id','marking_id','principal_kind','principal_id','role']),
  'grantPolicies', pg_temp.access_live('dados.data_policies', $$j->>'deleted_at' IS NULL AND j->'definition'->>'type' = 'grant'$$, ARRAY['tenant_id','workspace_id','policy_id','revision']),
  'shareRecipients', pg_temp.access_live('dados.open_share_recipients', $$j->>'revoked_at' IS NULL$$, ARRAY['tenant_id','workspace_id','recipient_id']),
  'shareActivations', pg_temp.access_live('dados.open_share_recipient_activations', $$j->>'state' = 'unused'$$, ARRAY['tenant_id','workspace_id','activation_id']),
  'shareAssignments', pg_temp.access_live('dados.open_share_assignments', $$(j->>'active')::boolean$$, ARRAY['tenant_id','workspace_id','share_id','recipient_id']),
  'shareGrants', pg_temp.access_live('dados.open_share_grants', $$(j->>'active')::boolean$$, ARRAY['tenant_id','policy_workspace_id','policy_id']),
  'shareBindings', pg_temp.access_live('dados.open_share_catalog_bindings', $$(j->>'active')::boolean$$, ARRAY['tenant_id','workspace_id','share_id','recipient_id','catalog_id']),
  'marketplaceAccess', pg_temp.access_live('dados.marketplace_access', $$j->>'status' IN ('Installed', 'Removed')$$, ARRAY['tenant_id','workspace_id','access_id','status'])
)::text AS access
SQL
)

query() { psql -d "$1" -v ON_ERROR_STOP=1 -At -c "$2"; }
lakebase_project_count() {
  local exists
  exists=$(query datacube "SELECT to_regclass('dados.lakebase_projects') IS NOT NULL") || die 'cadastro Datacube Database indisponível'
  if [ "$exists" = t ]; then query datacube 'SELECT count(*) FROM dados.lakebase_projects'; else printf '0\n'; fi
}

# --- exclusion ledger exported to the volume outside the backup --------------------------------------------------------------------

ledger_export() {
  mkdir -p /ledger
  tmp=/ledger/.ledger.ndjson.$$.tmp
  access=/ledger/.access.json.$$.tmp
  # LOCK ... SHARE MODE: wait for transactions that are entering the ledger to finish and secure the new ones for a few milliseconds. Without the lock,
  # a checkpoint 5 not yet confirmed could enter the ledger after the 6 has already been exported, and the file (which only grows) could never again
  # win the 5 without being left to be prefixed by yourself.
  # The date is read before the transaction: the snapshot is after it, so everything that has been deleted until this date is in the file. Read later, the date could
  # state a moment later than the file covers, and the operator would accept in the restorate a date younger than the ledger indeed is.
  exported_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  psql -d datacube -v ON_ERROR_STOP=1 -q -At > "$tmp" <<SQL
BEGIN;
SET LOCAL lock_timeout = '30s';
LOCK TABLE fundacao.deletion_ledger IN SHARE MODE;
$LEDGER_SQL;
\\o $access
$ACCESS_SQL;
\\o
COMMIT;
SQL
  if [ -f /ledger/ledger.ndjson ]; then
    old=$(wc -c < /ledger/ledger.ndjson)
    # Ledger only grows: the new file needs to start with the bytes of the old one. Divergence = other database or tampered ledger; it is not overwritten.
    if ! cmp -s -n "$old" /ledger/ledger.ndjson "$tmp"; then
      rm -f "$tmp" "$access"
      die "o ledger exportado em /ledger diverge do ledger do banco (o arquivo antigo não é prefixo do novo). Nada foi sobrescrito." 3
    fi
  fi
  chmod 0644 "$tmp"
  mv -f "$tmp" /ledger/ledger.ndjson
  # The date of export is next door: the rest of the show and if it cannot export again, requires the operator to accept ESSA date.
  last=$(tail -n 1 /ledger/ledger.ndjson | sed -n 's/.*"checkpoint" *: *\([0-9][0-9]*\).*/\1/p')
  [ -s "$access" ] || die "não consegui ler o estado do acesso para guardar com o ledger" 3
  {
    printf '{"exportedAt":"%s","entries":%s,"checkpoint":%s,"access":' "$exported_at" "$(wc -l < /ledger/ledger.ndjson | tr -d ' ')" "${last:-0}"
    tr -d '\n' < "$access"
    printf '}\n'
  } > "/ledger/.ledger.meta.$$.tmp"
  rm -f "$access"
  chmod 0644 "/ledger/.ledger.meta.$$.tmp"
  mv -f "/ledger/.ledger.meta.$$.tmp" /ledger/ledger.meta.json
  chmod 0755 /ledger
}

cmd_ledger_export() {
  ledger_export
  say "ledger de exclusão exportado: $(wc -l < /ledger/ledger.ndjson) exclusão(ões), $(wc -c < /ledger/ledger.ndjson) bytes (volume fora do backup)"
  if [ -n "${DATACUBE_LEDGER_OUT_NAME:-}" ]; then
    case $DATACUBE_LEDGER_OUT_NAME in ''|.*|*[!A-Za-z0-9._-]*) die "nome de arquivo de ledger inválido: $DATACUBE_LEDGER_OUT_NAME (use letras, dígitos, ponto, hífen e sublinhado)" ;; esac
    [ -d /ledger-out ] || die "a pasta de saída do ledger não está montada"
    install -m 0600 /ledger/ledger.ndjson "/ledger-out/$DATACUBE_LEDGER_OUT_NAME"
    install -m 0600 /ledger/ledger.meta.json "/ledger-out/$DATACUBE_LEDGER_OUT_NAME.meta.json"
    # Only the two files generated: the folder is user's (it may be his documents) and its owner does not change.
    give_back "/ledger-out/$DATACUBE_LEDGER_OUT_NAME" "/ledger-out/$DATACUBE_LEDGER_OUT_NAME.meta.json"
    say "cópia do ledger gravada fora do Docker: $DATACUBE_LEDGER_OUT_NAME (e $DATACUBE_LEDGER_OUT_NAME.meta.json). Guarde junto do arquivo de chaves."
  fi
}

# --- barrier: writing has already stopped; it remains to be seen that there is no transaction left ----------------------------------------------------------------

busy_sessions() {
  query postgres "SELECT count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND datname IN ('datacube', 'polaris') AND usename <> 'postgres' AND (state <> 'idle' OR xact_start IS NOT NULL)"
}

wait_for_quiet() {
  limit=${DATACUBE_BARRIER_TIMEOUT:-60}
  waited=0
  while :; do
    busy=$(busy_sessions)
    prepared=$(query postgres 'SELECT count(*) FROM pg_prepared_xacts')
    if [ "$busy" = 0 ] && [ "$prepared" = 0 ]; then return 0; fi
    if [ "$waited" -ge "$limit" ]; then
      die "a barreira não fechou em ${limit}s: $busy sessão(ões) com transação em curso e $prepared transação(ões) preparada(s). Nada foi copiado." 4
    fi
    sleep 1
    waited=$((waited + 1))
  done
}

# --- uses of the package ----------------------------------------------------------------------------------------------------------------------------------------------------------

sha_of() { sha256sum "$1" | cut -d' ' -f1; }
size_of() { wc -c < "$1" | tr -d ' '; }

component() {
  # component <id><type><file> [extra JSON already with the initial comma]
  printf '{"id":"%s","kind":"%s","file":"%s","sha256":"%s","bytes":%s%s}' "$1" "$2" "$3" "$(sha_of "$out/$3")" "$(size_of "$out/$3")" "${4:-}"
}

tar_volume() {
  # tar_volume <volume> <file>: cold copy of volume content (numerical owners preserved, stable order).
  [ -d "/volumes/$1" ] || die "o volume $1 não está montado"
  tar --numeric-owner --sort=name -C "/volumes/$1" -cf "$out/$2" .
}

peak_memory() {
  # Cgroup memory peak of this container (includes the file cache that the tar reads), in MiB; "unavailable" outside Linux.
  for file in /sys/fs/cgroup/memory.peak /sys/fs/cgroup/memory/memory.max_usage_in_bytes; do
    if [ -r "$file" ]; then
      value=$(cat "$file" 2>/dev/null || true)
      case $value in ''|*[!0-9]*) ;; *) echo $((value / 1048576)); return 0 ;; esac
    fi
  done
  echo indisponível
}

# --- backup -----------------------------------------------------------------------------------------------------------------------------

# Backup that fails in the middle leaves no half package or orphaned key file (only deletes what ESTA execution created).
mine=0
cleanup_partial() {
  status=$?
  trap - EXIT
  if [ "${LB_BARRIER_ACTIVE:-0}" = 1 ]; then
    if ! lakebase_reopen; then printf 'backup: recuperação Datacube Database pendente; o próximo preparo tentará novamente antes de abrir a API\n' >&2; status=1; fi
  fi
  if [ "$status" -ne 0 ] && [ "$mine" = 1 ]; then
    rm -rf "${out:-/nonexistent}" "/chaves/${id:-x}.keys.tar" "/chaves/${id:-x}.keys.tar.sha256"
  fi
  exit "$status"
}

cmd_backup() {
  trap cleanup_partial EXIT
  id=${DATACUBE_BACKUP_ID:?DATACUBE_BACKUP_ID}
  case $id in bk-*) ;; *) die "identificador de backup inválido: $id" ;; esac
  out=/backup/$id
  [ ! -e "$out" ] || die "o backup $id já existe em $out"
  started=$(date +%s)
  days=${DATACUBE_BACKUP_RETENTION_DAYS:-30}
  case $days in ''|*[!0-9]*) die "DATACUBE_BACKUP_RETENTION_DAYS inválido: $days" ;; esac
  [ "$(query datacube "SELECT coalesce(to_regclass('operacao.backups')::text, '')")" = "operacao.backups" ] || die "a tabela operacao.backups não existe: rode \"datacube up\" uma vez (aplica as migrations) e tente de novo" 5
  [ "$(query postgres "SELECT 1 FROM pg_database WHERE datname = 'polaris'")" = 1 ] || die "o banco do Polaris não existe: a instalação não terminou o up" 5
  [ -f /volumes/storage_client/publisher.json ] || die "falta a credencial do publicador (storage_client/publisher.json): rode \"datacube up\" até o fim" 5

  say "backup $id: esperando as transações em curso (barreira)..."
  wait_for_quiet
  mkdir -p "$out"
  mine=1
  chmod 0700 "$out"
  stage=/tmp/chaves
  rm -rf "$stage"
  mkdir -p "$stage/secrets" "$stage/storage-client" "$stage/idp-data"
  chmod 0700 "$stage"
  if declare -F lakebase_backup >/dev/null; then
    lakebase_backup "$out" "$stage"
  elif [ "$(lakebase_project_count)" != 0 ]; then
    die 'backup recusado: Datacube Database exige sua dependência gerenciada e ferramenta de cópia'
  fi

  installation=$(sed -n 's/.*"installationId":"\([^"]*\)".*/\1/p' /etc/datacube/installation.json | head -n 1)
  version=$(sed -n 's/.*"version":"\([^"]*\)".*/\1/p' /etc/datacube/installation.json | head -n 1)
  case $installation in ''|*[!A-Za-z0-9_.:-]*) die "installation.json sem installationId válido" ;; esac
  case $version in ''|*[!A-Za-z0-9_.:-]*) die "installation.json sem version válida" ;; esac
  created=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  retain=$(date -u -d "+${days} days" +%Y-%m-%dT%H:%M:%SZ)

  say "backup $id: ledger de exclusão (volume fora do backup)..."
  ledger_export
  ledger_entries=$(wc -l < /ledger/ledger.ndjson | tr -d ' ')
  ledger_bytes=$(size_of /ledger/ledger.ndjson)
  ledger_sha=$(sha_of /ledger/ledger.ndjson)
  ledger_checkpoint=$(query datacube 'SELECT coalesce(max(checkpoint), 0) FROM fundacao.deletion_ledger')
  [ "$(query datacube 'SELECT count(*) FROM fundacao.deletion_ledger')" = "$ledger_entries" ] || die "o ledger exportado não tem as mesmas linhas do banco" 3

  snapshots=$(query datacube "$SNAPSHOTS_SQL")
  snapshots_count=${snapshots%%|*}
  snapshots_digest="sha256:${snapshots#*|}"

  say "backup $id: pg_dump (papéis sem senha, datacube, polaris)..."
  pg_dumpall --globals-only --no-role-passwords > "$out/postgres-globals.sql"
  pg_dump --format=custom --compress=6 --no-sync --dbname=datacube --file="$out/postgres-datacube.dump"
  pg_dump --format=custom --compress=6 --no-sync --dbname=polaris --file="$out/postgres-polaris.dump"

  say "backup $id: cópia fria do SeaweedFS e do estado do Polaris..."
  tar_volume seaweedfs_data seaweedfs-data.tar
  tar_volume polaris_state polaris-state.tar
  tar_volume map_regions map-regions.tar
  # Public digest in the config component, covered by the manifest; SQLite/chaves are at the separate tar.
  [ -f /volumes/idp_data/dex.db ] && [ -s /volumes/idp_data/dex.db ] && [ ! -L /volumes/idp_data/dex.db ] || die 'Dex sem banco persistido regular: backup recusado' 6
  sha_of /volumes/idp_data/dex.db > /tmp/idp-state.sha256
  config_files=(installation.json images.lock.json compact.json)
  if [ -f /etc/datacube/compute-config.json ]; then config_files+=(compute-config.json); fi
  tar --numeric-owner -cf "$out/config.tar" -C /etc/datacube "${config_files[@]}" -C /tmp idp-state.sha256

  printf '{"schema":1,"backupId":"%s","createdAt":"%s","installation":{"id":"%s","version":"%s","profile":"compact"},' "$id" "$created" "$installation" "$version" > "$out/manifest.json"
  {
    printf '"components":['
    component postgres-globals postgres-globals postgres-globals.sql
    printf ','
    component postgres-datacube postgres-dump postgres-datacube.dump ',"database":"datacube"'
    printf ','
    component postgres-polaris postgres-dump postgres-polaris.dump ',"database":"polaris"'
    printf ','
    component seaweedfs-data volume-tar seaweedfs-data.tar ',"volume":"seaweedfs_data"'
    printf ','
    component polaris-state volume-tar polaris-state.tar ',"volume":"polaris_state"'
    printf ','
    component map-regions volume-tar map-regions.tar ',"volume":"map_regions"'
    printf ','
    if [ -f "$out/lakebase-databases.tar" ]; then component postgres-lakebase lakebase-dumps lakebase-databases.tar; printf ','; fi
    component config config-tar config.tar
    printf '],"ledger":{"checkpoint":%s,"entries":%s,"bytes":%s,"sha256":"%s"},' "$ledger_checkpoint" "$ledger_entries" "$ledger_bytes" "$ledger_sha"
    printf '"snapshots":{"count":%s,"digest":"%s"},' "$snapshots_count" "$snapshots_digest"
    printf '"keys":{"provider":"local-file","id":"%s.keys.tar","storedSeparately":true},' "$id"
    printf '"retention":{"days":%s,"retainUntil":"%s"},' "$days" "$retain"
    printf '"tools":{"postgres":"%s","format":1}}\n' "$(psql -d postgres -At -c 'SHOW server_version' | cut -d' ' -f1)"
  } >> "$out/manifest.json"
  manifest_sha=$(sha_of "$out/manifest.json")
  (cd "$out" && sha256sum postgres-globals.sql postgres-datacube.dump postgres-polaris.dump seaweedfs-data.tar polaris-state.tar map-regions.tar config.tar manifest.json > SHA256SUMS)
  if [ -f "$out/lakebase-databases.tar" ]; then (cd "$out" && sha256sum lakebase-databases.tar >> SHA256SUMS); fi

  say "backup $id: verificando o pacote..."
  (cd "$out" && sha256sum --check --quiet SHA256SUMS) || die "os hashes do pacote não conferem logo depois de gravar"
  for dump in postgres-datacube.dump postgres-polaris.dump; do pg_restore --list "$out/$dump" > /dev/null || die "$dump não é um dump legível"; done
  for archive in seaweedfs-data.tar polaris-state.tar map-regions.tar config.tar; do tar -tf "$out/$archive" > /dev/null || die "$archive não é um tar legível"; done
  if [ -f "$out/lakebase-databases.tar" ]; then tar -tf "$out/lakebase-databases.tar" > /dev/null || die 'cópia lógica Datacube Database ilegível'; fi

  # Keys: separate domain. The above data package has no secret; here the file is born separately, connected to the manifest by digest.
  say "backup $id: arquivo de chaves (à parte, nunca dentro do pacote)..."
  cp -L /run/secrets/* "$stage/secrets/"
  cp -L /volumes/storage_client/publisher.json "$stage/storage-client/"
  # Dex stopped by CLI: SQLite and private keys only go in the key file.
  cp -a /volumes/idp_data/. "$stage/idp-data/"
  printf '{"backupId":"%s","manifestDigest":"sha256:%s","installationId":"%s","createdAt":"%s"}\n' "$id" "$manifest_sha" "$installation" "$created" > "$stage/BACKUP.json"
  keys=/chaves/$id.keys.tar
  (umask 077 && tar --numeric-owner -C "$stage" -cf "$keys" BACKUP.json secrets storage-client idp-data)
  rm -rf "$stage"
  (cd /chaves && sha256sum "$id.keys.tar" > "$id.keys.tar.sha256")
  chmod 0600 "$keys" "$keys.sha256"

  say "backup $id: registrando em operacao.backups..."
  psql -d datacube -v ON_ERROR_STOP=1 -q -v id="$id" -v digest="sha256:$manifest_sha" -v inst="$installation" -v retain="$retain" -v created="$created" -v manifest="$(cat "$out/manifest.json")" <<'SQL'
INSERT INTO operacao.backups (tenant_id, backup_id, installation_id, state, manifest_digest, manifest, retain_until, created_at)
SELECT t.tenant_id, :'id', :'inst', 'verified', :'digest', :'manifest'::jsonb, :'retain'::timestamptz, :'created'::timestamptz
  FROM (SELECT tenant_id FROM fundacao.memberships UNION SELECT tenant_id FROM fundacao.assets UNION SELECT tenant_id FROM fundacao.deletion_ledger) t
ON CONFLICT DO NOTHING;
SQL

  elapsed=$(( $(date +%s) - started ))
  peak=$(peak_memory)
  printf '{"backupId":"%s","seconds":%s,"cgroupPeakMiB":"%s","limitMiB":512,"ledgerCheckpoint":%s,"datasets":%s}\n' "$id" "$elapsed" "$peak" "$ledger_checkpoint" "$snapshots_count" > "$out/backup-report.json"
  give_back "$out" "$keys" "$keys.sha256"

  mine=0
  say "backup $id: pronto em ${elapsed}s"
  say "  pacote de dados:  $out ($(du -sk "$out" | cut -f1) KiB, sem nenhuma chave)"
  say "  arquivo de chaves: $keys (guarde FORA desta máquina; sem ele o restore não abre)"
  say "  ledger de exclusão: $ledger_entries exclusão(ões) até o checkpoint $ledger_checkpoint, no volume fora do backup"
  say "  datasets com snapshot: $snapshots_count"
  say "  pico de memória do backup (cgroup): $peak MiB de 512 MiB"
  say "BACKUP_ID=$id"
}

# ---check --------------------------------------------------------------------------------------------------------------------------------------------------------

verify_dex_archive() {
  [ "$(tar -tf /keys-in/keys.tar | grep -cx 'idp-data/dex.db')" = 1 ] || die 'arquivo de chaves F2 sem banco Dex único; use ferramenta F1 para backup F1' 6
  if tar -tvf /keys-in/keys.tar | cut -c1 | grep -Eq '^[^-d]'; then die 'arquivo de chaves contém link/dispositivo' 6; fi
  dex_expected=$(tar -xOf /backup/config.tar idp-state.sha256 2>/dev/null) || die 'config sem digest Dex: backup F1 exige migração explícita' 6
  [[ "$dex_expected" =~ ^[a-f0-9]{64}$ ]] || die 'digest Dex inválido' 6
  tar -xOf /keys-in/keys.tar idp-data/dex.db > /tmp/dex-check.db
  [ -s /tmp/dex-check.db ] && [ "$(sha_of /tmp/dex-check.db)" = "$dex_expected" ] || die 'banco Dex vazio, corrompido ou trocado' 6
  rm -f /tmp/dex-check.db
}

cmd_verify() {
  [ -f /backup/SHA256SUMS ] || die "SHA256SUMS ausente em /backup: não é uma pasta de backup do Datacube" 6
  (cd /backup && sha256sum --check --quiet SHA256SUMS) || die "os hashes do pacote não conferem: o backup está corrompido ou foi alterado" 6
  # The manifesto and SHA256SUMS must say the same for each component: SHA256SUMS checks the files, the manifesto is what the rest of the manifesto and the contract read.
  declared=0
  for pair in $(grep -o '"file":"[^"]*","sha256":"[a-f0-9]*"' /backup/manifest.json | sed 's/"file":"\([^"]*\)","sha256":"\([a-f0-9]*\)"/\1=\2/'); do
    file=${pair%%=*}
    hash=${pair#*=}
    [ "$(awk -v f="$file" '$2 == f || $2 == "*" f { print $1 }' /backup/SHA256SUMS | head -n 1)" = "$hash" ] || die "o manifesto e o SHA256SUMS não concordam sobre $file: o pacote foi alterado" 6
    declared=$((declared + 1))
  done
  listed=$(grep -Evc ' \*?manifest\.json$' /backup/SHA256SUMS || true)
  { [ "$declared" -gt 0 ] && [ "$declared" -eq "$listed" ]; } || die "o manifesto declara $declared componente(s) e o SHA256SUMS lista $listed: o pacote foi alterado" 6
  if [ -f /keys-in/keys.tar ]; then
    expected=$(tar -xOf /keys-in/keys.tar BACKUP.json 2>/dev/null | sed -n 's/.*"manifestDigest":"sha256:\([a-f0-9]*\)".*/\1/p' | head -n 1)
    [ -n "$expected" ] || die "o arquivo de chaves não tem BACKUP.json válido" 6
    [ "$expected" = "$(sha_of /backup/manifest.json)" ] || die "o arquivo de chaves não pertence a este backup (o digest do manifesto é outro)" 6
    verify_dex_archive
    say "pacote íntegro e arquivo de chaves pertence a este backup"
  else
    say "pacote íntegro (sem arquivo de chaves para conferir)"
  fi
}

# --- restoration (installation RESTAURADA, isolated project) ----------------------------------------------------------------------------

safe_archive() {
  # Refuses to be with absolute path or with "..": the restorre only writes within the volume of destination.
  if tar -tf "$1" | grep -Eq '(^/|(^|/)\.\.(/|$))'; then die "$1 tem caminho fora do destino" 6; fi
}

# The gate volume is from the API user (uid 1000): the tool (root) leaves it so and puts the manifesto there for the finish read.
prepare_gate_volume() {
  [ -d /gate ] || die "o volume do portão não está montado"
  chown 1000:1000 /gate
  chmod 0755 /gate
}

cmd_restore_db() {
  cmd_verify
  prepare_gate_volume
  install -o 1000 -g 1000 -m 0644 /backup/manifest.json /gate/manifest.json
  say "restore: papéis do cluster (sem senha; o bootstrap as refaz a partir das chaves)..."
  psql -d postgres -v ON_ERROR_STOP=0 -q -f /backup/postgres-globals.sql > /tmp/globals.log 2>&1 || true
  # `postgres` role already exists in the new cluster; any other error is a real failure.
  other=$(grep -E 'ERROR' /tmp/globals.log | grep -v 'role "postgres" already exists' || true)
  [ -z "$other" ] || die "falha ao criar os papéis: $other"
  say "restore: banco datacube..."
  pg_restore --exit-on-error --single-transaction --dbname=datacube /backup/postgres-datacube.dump
  say "restore: banco polaris..."
  if [ "$(query postgres "SELECT 1 FROM pg_database WHERE datname = 'polaris'")" != 1 ]; then psql -d postgres -v ON_ERROR_STOP=1 -q -c 'CREATE DATABASE polaris OWNER polaris'; fi
  pg_restore --exit-on-error --single-transaction --dbname=polaris /backup/postgres-polaris.dump
  if declare -F lakebase_restore >/dev/null; then
    lakebase_restore /backup
  elif [ -f /backup/lakebase-databases.tar ] || [ "$(lakebase_project_count)" != 0 ]; then
    die 'restore recusado: dados Datacube Database sem dependência gerenciada; tráfego permanece fechado'
  fi
  say "restore: bancos restaurados"
}

extract_empty() {
  # extract_empty <file> <volume>: only extract in volume VAZIO (restore never mixes with data already available).
  [ -d "/volumes/$2" ] || die "o volume $2 não está montado"
  if [ -n "$(ls -A "/volumes/$2")" ]; then die "o volume $2 da instalação restaurada não está vazio: o restore só roda em volumes novos" 6; fi
  safe_archive "/backup/$1"
  tar --numeric-owner --same-owner -p -xf "/backup/$1" -C "/volumes/$2"
}

restore_map_regions() {
  # Pre-Map packages remain restored when they have no active regions.
  # With active metadata, omitting files would leave the database pointing to lost maps.
  if [ -f /backup/map-regions.tar ]; then
    grep -q '"id":"map-regions"' /backup/manifest.json || die 'arquivo de regiões sem componente no manifesto' 6
    extract_empty map-regions.tar map_regions
  elif [ "$(query datacube "SELECT to_regclass('aplicacoes.map_regions') IS NOT NULL")" = t ]; then
    [ "$(query datacube "SELECT count(*) FROM aplicacoes.map_regions WHERE state <> 'removed'")" = 0 ] || die 'backup antigo sem arquivos das regiões ativas: preserve o volume original e gere um novo backup completo' 6
  fi
}

cmd_restore_volumes() {
  say "restore: SeaweedFS e estado do Polaris (cópia fria)..."
  extract_empty seaweedfs-data.tar seaweedfs_data
  extract_empty polaris-state.tar polaris_state
  restore_map_regions
  [ -f /keys-in/keys.tar ] || die "falta o arquivo de chaves (credencial do publicador do Polaris)" 6
  safe_archive /keys-in/keys.tar
  verify_dex_archive
  [ -z "$(ls -A /volumes/idp_data)" ] || die 'volume do Dex não está vazio' 6
  tar -xf /keys-in/keys.tar -C /volumes/idp_data --strip-components=1 --same-owner idp-data
  [ -s /volumes/idp_data/dex.db ] && [ ! -L /volumes/idp_data/dex.db ] || die 'banco Dex ausente ou inválido após extração' 6
  [ "$(sha_of /volumes/idp_data/dex.db)" = "$dex_expected" ] || die 'banco Dex trocado após extração' 6
  printf '%s\n' "$dex_expected" > /gate/idp-state.sha256
  chmod 0644 /gate/idp-state.sha256
  chown -R 1001:1001 /volumes/idp_data
  [ -z "$(ls -A /volumes/storage_client)" ] || die "o volume storage_client da instalação restaurada não está vazio" 6
  tar -xf /keys-in/keys.tar -C /volumes/storage_client --strip-components=1 --no-same-owner storage-client
  [ -f /volumes/storage_client/publisher.json ] || die "o arquivo de chaves não tem a credencial do publicador"
  # The API user (node, 1000) reads this folder; the API Dockerfile creates it.
  chown -R 1000:1000 /volumes/storage_client
  chmod 0750 /volumes/storage_client
  say "restore: volumes restaurados"
}

cmd_ledger_copy() {
  [ -f /ledger-source/ledger.ndjson ] || die "o volume de origem do ledger não tem ledger.ndjson" 6
  mkdir -p /ledger
  if [ -f /ledger/ledger.ndjson ] && ! cmp -s -n "$(wc -c < /ledger/ledger.ndjson)" /ledger/ledger.ndjson /ledger-source/ledger.ndjson; then die "o ledger da instalação restaurada diverge do de origem; nada foi sobrescrito" 3; fi
  install -m 0644 /ledger-source/ledger.ndjson "/ledger/.ledger.ndjson.$$.tmp"
  mv -f "/ledger/.ledger.ndjson.$$.tmp" /ledger/ledger.ndjson
  if [ -f /ledger-source/ledger.meta.json ]; then
    install -m 0644 /ledger-source/ledger.meta.json "/ledger/.ledger.meta.$$.tmp"
    mv -f "/ledger/.ledger.meta.$$.tmp" /ledger/ledger.meta.json
  fi
  chmod 0755 /ledger
  say "ledger de exclusão copiado para o volume da instalação restaurada"
}

# Ledger that came from a file (ledger-export --out): enters the volume VAZIO of the restored installation, which becomes the origin of the ledger in the restorare.
cmd_ledger_load() {
  name=${DATACUBE_LEDGER_IN_NAME:?DATACUBE_LEDGER_IN_NAME}
  case $name in ''|.*|*[!A-Za-z0-9._-]*) die "nome de arquivo de ledger inválido: $name" 6 ;; esac
  [ -f "/ledger-in/$name" ] || die "o arquivo de ledger $name não está na pasta informada" 6
  mkdir -p /ledger
  # Purge preserves the ledger volume. Reusing the project requires a matching ledger.
  if [ -e /ledger/ledger.ndjson ]; then
    cmp -s "/ledger-in/$name" /ledger/ledger.ndjson || die "o volume do ledger da instalação restaurada já tem OUTRO ledger (de um restore anterior): apague o volume ou escolha outro --project" 6
    say "o volume do ledger da instalação restaurada já tem este mesmo ledger; seguindo"
  else
    install -m 0644 "/ledger-in/$name" "/ledger/.ledger.ndjson.$$.tmp"
    mv -f "/ledger/.ledger.ndjson.$$.tmp" /ledger/ledger.ndjson
    say "ledger de exclusão carregado do arquivo $name"
  fi
  if [ -f "/ledger-in/$name.meta.json" ]; then
    install -m 0644 "/ledger-in/$name.meta.json" "/ledger/.ledger.meta.$$.tmp"
    mv -f "/ledger/.ledger.meta.$$.tmp" /ledger/ledger.meta.json
  fi
  chmod 0755 /ledger
}

cmd_report_export() {
  [ -f /gate/reconciliation-report.json ] || { say "sem relatório de reconciliação (o restore parou antes)"; return 0; }
  install -m 0644 /gate/reconciliation-report.json /report/reconciliation-report.json
  give_back /report
  say "relatório de reconciliação em /report/reconciliation-report.json"
}

case ${1:-} in
  backup) cmd_backup ;;
  ledger-export) cmd_ledger_export ;;
  verify) cmd_verify ;;
  restore-db) cmd_restore_db ;;
  restore-volumes) cmd_restore_volumes ;;
  ledger-load) cmd_ledger_load ;;
  ledger-copy) cmd_ledger_copy ;;
  report-export) cmd_report_export ;;
  *) die "uso: backup-tool.sh backup | ledger-export | verify | restore-db | restore-volumes | ledger-load | ledger-copy | report-export" 64 ;;
esac
