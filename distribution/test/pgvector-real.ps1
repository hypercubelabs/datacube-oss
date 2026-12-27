# DAT-198: real test in stages with the distribution CLI, without stunts.
# Run in worktree: prepare, legacy-up, upgrade, backup, destroy, restore, verify, clean.
# The test copies only rename local image tags: no CLI algorithm changes.
# Projects, doors, volumes, secrets and images are unique; 8470/8480 are never targets.
param([Parameter(Mandatory)][ValidateSet('prepare','legacy-up','upgrade','backup','destroy','restore','verify','stop','clean')][string]$Step,
      [string]$LegacyRef, [string]$CandidateRef = 'HEAD')
$ErrorActionPreference = 'Stop'
$proofRepo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$proofRoot = Join-Path $proofRepo '.local/dat198'
$sourceProject = 'dat198-pgvector-source'
$targetProject = 'dat198-pgvector-restored'
$sourceInstall = Join-Path $proofRoot 'install-source'
$targetInstall = Join-Path $proofRoot 'install-restored'
$utf8 = [Text.UTF8Encoding]::new($false)
New-Item -ItemType Directory -Force $proofRoot | Out-Null

function Assert-Native([string]$Operation) { if ($LASTEXITCODE -ne 0) { throw "$Operation falhou: $LASTEXITCODE" } }
function Write-Json([string]$Path, $Value) { [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 30), $utf8) }
function Read-Json([string]$Name) { Get-Content -Raw -LiteralPath (Join-Path $proofRoot $Name) | ConvertFrom-Json }
function Assert-Equal($Actual, $Expected, [string]$Name) {
    if (($Actual | ConvertTo-Json -Depth 30 -Compress) -cne ($Expected | ConvertTo-Json -Depth 30 -Compress)) { throw "Divergência: $Name" }
}
function Sql([string]$ProjectName, [string]$Query) {
    if ($ProjectName -notin @($sourceProject,$targetProject)) { throw 'projeto fora do ensaio' }
    $result = $Query | & docker exec -i "$ProjectName-postgres-1" psql -X -q -A -t -U postgres -d datacube -v ON_ERROR_STOP=1
    Assert-Native 'SQL real'
    return ($result -join "`n").Trim()
}
function Normal-State([string]$ProjectName) {
    Sql $ProjectName "SELECT coalesce(json_agg(json_build_array(tenant_id,workspace_id,subject_id,subject_kind) ORDER BY tenant_id,subject_id),'[]') FROM fundacao.memberships WHERE tenant_id LIKE 'dat198-%';"
}
function Vector-State([string]$ProjectName) {
    $q = @'
SET enable_seqscan=off;
SELECT json_build_object(
 'normal', (SELECT json_agg(json_build_array(tenant_id,workspace_id,subject_id,subject_kind) ORDER BY tenant_id,subject_id) FROM fundacao.memberships WHERE tenant_id LIKE 'dat198-%'),
 'rows', (SELECT json_agg(json_build_array(tenant_id,workspace_id,probe_id,label,embedding::text) ORDER BY tenant_id,probe_id) FROM tess.vector_probes),
 'extension', (SELECT extversion FROM pg_extension WHERE extname='vector'),
 'index', (SELECT json_build_array(am.amname,i.indisvalid,i.indisready,pg_get_indexdef(i.indexrelid)) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am am ON am.oid=c.relam WHERE c.relname='vector_probes_embedding_hnsw'),
 'rls', (SELECT json_build_array(relrowsecurity,relforcerowsecurity) FROM pg_class WHERE oid='tess.vector_probes'::regclass),
 'nearest', (SELECT json_agg(json_build_array(probe_id,distance) ORDER BY distance) FROM (SELECT probe_id,embedding <-> '[0,0,0]'::vector AS distance FROM tess.vector_probes WHERE tenant_id='dat198-a' ORDER BY embedding <-> '[0,0,0]'::vector LIMIT 3) nearest),
 'nearestHnsw', (SELECT json_agg(json_build_array(probe_id,distance) ORDER BY distance) FROM (SELECT probe_id,embedding <-> '[0,0,0]'::vector AS distance FROM tess.vector_probes ORDER BY embedding <-> '[0,0,0]'::vector LIMIT 3) nearest));
'@
    (Sql $ProjectName $q) | ConvertFrom-Json
}
function Snapshot([string]$Name, [string]$Ref) {
    $path = Join-Path $proofRoot $Name
    if (Test-Path -LiteralPath $path) { throw "Snapshot já existe: $path" }
    $sha = (& git -C $proofRepo rev-parse $Ref).Trim(); Assert-Native 'resolve ref'
    $archive = Join-Path $proofRoot "$Name.tar"
    & git -C $proofRepo archive --format=tar "--output=$archive" $sha; Assert-Native 'git archive'
    New-Item -ItemType Directory $path | Out-Null
    & tar -xf $archive -C $path; Assert-Native 'extrair snapshot'
    Remove-Item -LiteralPath $archive
    # Only exchange local tags in disposable copies, including direct calls to
    # identity preparation. Thus builds do not overwrite images of the usage installation.
    $files = @(Get-ChildItem (Join-Path $path 'distribution/cli') -File) + @(Get-ChildItem (Join-Path $path 'distribution/compose/services') -File)
    foreach ($file in $files) {
        $before = [IO.File]::ReadAllText($file.FullName)
        $after = [regex]::Replace($before, 'datacube-(api|dispatcher|gateway|idp|egress|egress-notifications):local', 'dat198-$1:local')
        if ($after -cne $before) { [IO.File]::WriteAllText($file.FullName, $after, $utf8) }
    }
    [IO.File]::WriteAllText((Join-Path $proofRoot "$Name.sha"), $sha, $utf8)
}
function Invoke-ProofCli([string]$SnapshotName, [string]$ProjectName, [string[]]$Arguments) {
    if ($ProjectName -notin @($sourceProject,$targetProject)) { throw 'projeto fora do ensaio' }
    foreach ($item in @(Get-ChildItem Env:DATACUBE_*)) { Remove-Item -LiteralPath "Env:$($item.Name)" }
    $env:DATACUBE_PROJECT = $ProjectName
    $env:DATACUBE_PORT = if ($ProjectName -eq $sourceProject) { '18598' } else { '18599' }
    $env:DATACUBE_HOME = if ($ProjectName -eq $sourceProject) { $sourceInstall } else { $targetInstall }
    $env:DATACUBE_BACKUP_DIR = Join-Path $proofRoot 'backups'
    $env:DATACUBE_BACKUP_CHAVES_DIR = Join-Path $proofRoot 'keys'
    $env:DATACUBE_VERSION = 'dat198-' + [IO.File]::ReadAllText((Join-Path $proofRoot "$SnapshotName.sha")).Substring(0,8)
    $cli = Join-Path $proofRoot "$SnapshotName/distribution/cli/datacube.ps1"
    # Separate process: keeps the original exit/locks/erros of CLI.
    & (Get-Process -Id $PID).Path -NoProfile -File $cli @Arguments
    Assert-Native 'CLI Datacube real'
}
switch ($Step) {
    prepare {
        if (-not $LegacyRef) { throw 'Informe -LegacyRef com a revisão anterior à adoção do pgvector para este ensaio de migração.' }
        Snapshot 'source-legacy' $LegacyRef
        Snapshot 'source-candidate' $CandidateRef
        Write-Json (Join-Path $proofRoot 'prepared.json') @{legacy=(Get-Content (Join-Path $proofRoot 'source-legacy.sha'));candidate=(Get-Content (Join-Path $proofRoot 'source-candidate.sha'));source=$sourceProject;target=$targetProject;ports=@(18598,18599)}
    }
    legacy-up {
        Invoke-ProofCli 'source-legacy' $sourceProject @('up','--force')
        Sql $sourceProject "INSERT INTO fundacao.memberships (tenant_id,workspace_id,subject_id,subject_kind) VALUES ('dat198-a','ws','dat198-person-a','human'),('dat198-b','ws','dat198-person-b','human');" | Out-Null
        Write-Json (Join-Path $proofRoot 'legacy.json') @{normal=(Normal-State $sourceProject);cluster=(Sql $sourceProject 'SELECT system_identifier::text FROM pg_control_system();');version=(Sql $sourceProject 'SHOW server_version;');extensions=(Sql $sourceProject "SELECT count(*) FROM pg_extension WHERE extname='vector';")}
        Assert-Equal (Read-Json 'legacy.json').extensions '0' 'imagem antiga sem vector'
    }
    upgrade {
        Invoke-ProofCli 'source-candidate' $sourceProject @('up','--force')
        $legacy = Read-Json 'legacy.json'
        Assert-Equal (Normal-State $sourceProject) $legacy.normal 'dados normais no upgrade'
        Assert-Equal (Sql $sourceProject 'SELECT system_identifier::text FROM pg_control_system();') $legacy.cluster 'mesmo cluster físico'
        Sql $sourceProject "INSERT INTO tess.vector_probes VALUES ('dat198-a','ws','near','perto','[1,0,0]'),('dat198-a','ws','middle','meio','[3,0,0]'),('dat198-a','ws','far','longe','[9,0,0]'),('dat198-b','ws','foreign','outro tenant','[0,0,0]');" | Out-Null
        $before = Vector-State $sourceProject
        Assert-Equal $before.extension '0.8.2' 'versão da extensão'
        Assert-Equal $before.rls @($true,$true) 'ENABLE e FORCE RLS'
        Assert-Equal @($before.index[0..2]) @('hnsw',$true,$true) 'HNSW válido e pronto'
        Assert-Equal @($before.nearest | ForEach-Object { $_[0] }) @('near','middle','far') 'vizinhos esperados'
        Assert-Equal @($before.nearestHnsw | ForEach-Object { $_[0] }) @('foreign','near','middle') 'vizinhos HNSW esperados'
        Write-Json (Join-Path $proofRoot 'before.json') $before
        $plan = Sql $sourceProject "SET enable_seqscan=off; EXPLAIN (ANALYZE, COSTS OFF) SELECT probe_id FROM tess.vector_probes ORDER BY embedding <-> '[0,0,0]'::vector LIMIT 3;"
        if ($plan -notmatch 'vector_probes_embedding_hnsw') { throw 'HNSW não usado antes do backup' }
        $plan | Set-Content (Join-Path $proofRoot 'before-plan.txt')
        Write-Json (Join-Path $proofRoot 'upgrade.json') @{sameCluster=$true;normalPreserved=$true;version=(Sql $sourceProject 'SHOW server_version;')}
    }
    backup {
        Invoke-ProofCli 'source-candidate' $sourceProject @('backup')
        $backup = Get-ChildItem (Join-Path $proofRoot 'backups') -Directory | Sort-Object Name | Select-Object -Last 1
        New-Item -ItemType Directory -Force (Join-Path $proofRoot 'ledger') | Out-Null
        $ledger = Join-Path $proofRoot 'ledger/ledger.ndjson'
        Invoke-ProofCli 'source-candidate' $sourceProject @('ledger-export','--out',$ledger)
        Write-Json (Join-Path $proofRoot 'backup.json') @{path=$backup.FullName;keys=(Join-Path $proofRoot "keys/$($backup.Name).keys.tar");ledger=$ledger;acceptedAt=(Get-Content -Raw "$ledger.meta.json" | ConvertFrom-Json).exportedAt}
    }
    destroy {
        Invoke-ProofCli 'source-candidate' $sourceProject @('purge','--yes')
        & docker volume inspect "${sourceProject}_pgdata" *> $null
        if ($LASTEXITCODE -eq 0) { throw 'volume original ainda existe' }
        Write-Json (Join-Path $proofRoot 'destroyed.json') @{originalPgdataAbsent=$true}
    }
    restore {
        $bk = Read-Json 'backup.json'
        # Preserves the ledger ISO bytes: PowerShell 7.5+ converts JSON dates into
        # DateTime, whose string cast uses another format and would be refused.
        $acceptedAt = [regex]::Match([IO.File]::ReadAllText("$($bk.ledger).meta.json"), '"exportedAt"\s*:\s*"([^"]+)"').Groups[1].Value
        if (-not $acceptedAt) { throw 'data do ledger ausente' }
        # Source destroyed. explicitly accepts the date of the exported ledger.
        Invoke-ProofCli 'source-candidate' $sourceProject @('restore',$bk.path,'--keys',$bk.keys,'--project',$targetProject,'--port','18599','--home',$targetInstall,'--ledger',$bk.ledger,'--accept-ledger-from',$acceptedAt,'--force')
    }
    verify {
        Assert-Equal (Vector-State $targetProject) (Read-Json 'before.json') 'dados, extensão, índice, RLS e vizinhos após restore'
        $plan = Sql $targetProject "SET enable_seqscan=off; EXPLAIN (ANALYZE, COSTS OFF) SELECT probe_id FROM tess.vector_probes ORDER BY embedding <-> '[0,0,0]'::vector LIMIT 3;"
        if ($plan -notmatch 'vector_probes_embedding_hnsw') { throw 'HNSW não usado após restore' }
        $plan | Set-Content (Join-Path $proofRoot 'after-plan.txt')
        $ready = Invoke-WebRequest 'http://127.0.0.1:18599/readyz' -TimeoutSec 10
        Assert-Equal $ready.StatusCode 200 'API restaurada pronta'
        Assert-Equal (Sql $targetProject "SELECT bool_and(state='verified' AND traffic_allowed AND reapplied_deletion_ledger) FROM operacao.restore_plans;") 't' 'portão restaurado'
        Assert-Equal (Sql $targetProject "BEGIN; SET LOCAL ROLE tess_owner; SELECT count(*) FROM tess.vector_probes; SET LOCAL app.tenant_id='dat198-b'; SELECT count(*) FROM tess.vector_probes; ROLLBACK;") "0`n1" 'RLS restaurado sem contexto e tenant B'
        if ((Sql $targetProject 'SELECT system_identifier::text FROM pg_control_system();') -eq (Read-Json 'legacy.json').cluster) { throw 'restore reutilizou cluster original' }
        Write-Json (Join-Path $proofRoot 'after.json') (Vector-State $targetProject)
        Write-Json (Join-Path $proofRoot 'verified.json') @{equal=$true;hnswUsed=$true;ready=200;gateVerified=$true;checkedAt=(Get-Date -Format o)}
        Write-Host 'DAT-198: restore verificado com dados, vector, HNSW, RLS e mesmos vizinhos.'
    }
    stop { Invoke-ProofCli 'source-candidate' $targetProject @('down') }
    clean { Invoke-ProofCli 'source-candidate' $targetProject @('purge','--yes') }
}
