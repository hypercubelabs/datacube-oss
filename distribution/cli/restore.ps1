# Datacube restore (DAT-35). Load this file after the backup helpers.
# Restore into an isolated Compose project with separate volumes, secrets and port.
#
# datacube restore <backup-directory|id> [--keys FILE] [--project NAME] [--port N] [--ledger FILE] [--accept-ledger-from DATE] [--ledger-volume NAME] [--home DIRECTORY] [--force]
#
# Export the deletion ledger from the original installation when PostgreSQL is available.
# This prevents restoring records deleted since the last export. For an offline source or an
# explicitly supplied ledger, require confirmation with --accept-ledger-from <date>.
#
# The restored API returns 503 on all routes except /healthz until storage and PostgreSQL
# recover, the deletion ledger is verified and reapplied, and the catalogs are reconciled.
# Missing keys or an invalid ledger keep the gate closed. The CLI reports the cause and exits with code 1.

function Write-RestoreUsage {
    Say 'uso: datacube restore <pasta-do-backup | id> [--keys ARQUIVO] [--project NOME] [--port N] [--ledger ARQUIVO] [--accept-ledger-from DATA] [--ledger-volume NOME] [--home PASTA] [--force]'
}

# The tar runs inside the file folder and gets only its name (the same care as restore.sh).
function Invoke-TarIn([string]$Directory, [string[]]$Arguments) {
    Push-Location -LiteralPath $Directory
    try {
        $output = & tar.exe @Arguments 2>$null
        $script:TarExit = $LASTEXITCODE
        return $output
    } finally { Pop-Location }
}

# Refuses the key file that has anything other than BACKUP.json, secrets/* and storage-client/* (no way out, link or device).
function Test-KeysArchive([string]$File) {
    $dir = Split-Path -Parent $File
    $name = Split-Path -Leaf $File
    $listing = @(Invoke-TarIn $dir @('-tf', $name))
    if ($script:TarExit -ne 0) { Fail "não consegui ler o arquivo de chaves $File" }
    $allowed = '^(BACKUP\.json|secrets/?|storage-client/?|idp-data/?|idp-data/[A-Za-z0-9_.-]+|secrets/[A-Za-z0-9_.-]+|storage-client/[A-Za-z0-9_.-]+)$'
    if (@($listing | Where-Object { ([string]$_) -notmatch $allowed }).Count -gt 0 -or @($listing).Count -eq 0) { Fail "o arquivo de chaves $File tem entradas fora do esperado (BACKUP.json, secrets/*, storage-client/*)" }
    if (@($listing | Where-Object { ([string]$_) -eq 'idp-data/dex.db' }).Count -ne 1) { Fail 'arquivo de chaves F2 precisa de exatamente um idp-data/dex.db; backup F1 exige ferramenta/migração F1 explícita.' }
    $detailed = @(Invoke-TarIn $dir @('-tvf', $name))
    if (@($detailed | Where-Object { ([string]$_).Length -gt 0 -and ([string]$_)[0] -notin @('-', 'd') }).Count -gt 0) { Fail "o arquivo de chaves $File tem entradas que não são arquivos comuns" }
}

function Write-RestoreStep([string]$Text) { Say "Restore: $Text" }

function Invoke-Restore {
    $sourceArg = ''; $keysFile = ''; $target = ''; $targetPort = ''; $ledgerVolume = ''; $ledgerFile = ''; $acceptLedgerFrom = ''; $restoreHome = ''; $force = $false
    for ($i = 0; $i -lt $Rest.Count; $i++) {
        $arg = $Rest[$i]
        switch ($arg) {
            '--keys' { if ($i + 1 -ge $Rest.Count) { Fail '--keys precisa de um arquivo' }; $i++; $keysFile = $Rest[$i] }
            '--project' { if ($i + 1 -ge $Rest.Count) { Fail '--project precisa de um nome' }; $i++; $target = $Rest[$i] }
            '--port' { if ($i + 1 -ge $Rest.Count) { Fail '--port precisa de um número' }; $i++; $targetPort = $Rest[$i] }
            '--ledger-volume' { if ($i + 1 -ge $Rest.Count) { Fail '--ledger-volume precisa de um nome' }; $i++; $ledgerVolume = $Rest[$i] }
            '--ledger' { if ($i + 1 -ge $Rest.Count) { Fail '--ledger precisa de um arquivo' }; $i++; $ledgerFile = $Rest[$i] }
            '--accept-ledger-from' { if ($i + 1 -ge $Rest.Count) { Fail '--accept-ledger-from precisa da data da exportação do ledger' }; $i++; $acceptLedgerFrom = $Rest[$i] }
            '--home' { if ($i + 1 -ge $Rest.Count) { Fail '--home precisa de uma pasta' }; $i++; $restoreHome = $Rest[$i] }
            '--force' { $force = $true }
            default {
                if ($arg.StartsWith('-')) { Fail "opção desconhecida para restore: $arg" }
                if ($sourceArg) { Fail 'informe um backup só' }
                $sourceArg = $arg
            }
        }
    }
    if (-not $sourceArg) { Write-RestoreUsage; exit 64 }
    Write-GateLeftoverWarning

    # --- o backup e as chaves ---
    $dirs = Get-BackupDirectories
    $backupPath = if (Test-Path -LiteralPath $sourceArg -PathType Container) { (Resolve-Path -LiteralPath $sourceArg).ProviderPath } else { Join-Path $dirs.Backup $sourceArg }
    if (-not ((Test-Path -LiteralPath (Join-Path $backupPath 'manifest.json')) -and (Test-Path -LiteralPath (Join-Path $backupPath 'SHA256SUMS')))) { Fail "$backupPath não é uma pasta de backup do Datacube (faltam manifest.json e SHA256SUMS)" }
    $backupId = Split-Path -Leaf $backupPath
    if ($backupId -notmatch '^bk-[A-Za-z0-9_.:-]+$') { Fail "nome de backup inválido: $backupId" }
    if (-not $keysFile) { $keysFile = Join-Path $dirs.Keys "$backupId.keys.tar" }
    $keysOk = $false
    if (Test-Path -LiteralPath $keysFile) {
        $keysOk = $true
        $keysFile = (Resolve-Path -LiteralPath $keysFile).ProviderPath
        Test-KeysArchive $keysFile
    }

    if (-not $keysOk) { Fail 'Restore recusado: SEM o arquivo de chaves. Recupere o .keys.tar original; nenhum serviço foi iniciado.' }

    # --- destination: design, volumes, folder and port that are NOT the installation in use ---
    $sourceProject = $Project; $sourcePort = $Port; $sourceHome = $DatacubeHome
    if (-not $target) { $target = "$sourceProject-restore" }
    if ($target.Length -gt 55) { Fail 'nome de projeto inválido: máximo de 55 caracteres; informe --project mais curto.' }
    if ($target -notmatch '^[a-z0-9][a-z0-9_-]*$') { Fail 'nome de projeto inválido: use letras minúsculas, dígitos, - e _ (começando por letra ou dígito).' }
    if ($target -eq $sourceProject) { Fail "o restore nunca roda sobre a instalação em uso: escolha um --project diferente de $sourceProject." }
    if (-not $targetPort) { $targetPort = [string]($sourcePort + 1) }
    if ($targetPort -notmatch '^[0-9]{1,5}$' -or [int]$targetPort -lt 1024 -or [int]$targetPort -gt 65535) { Fail 'porta inválida: use um número de 1024 a 65535.' }
    if ([int]$targetPort -eq $sourcePort) { Fail "a porta $targetPort é a da instalação em uso: escolha outra com --port." }
    if (-not $restoreHome) { $restoreHome = Join-Path $sourceHome "restores\$target" }
    if ((Test-Path -LiteralPath $restoreHome) -and @(Get-ChildItem -Force -LiteralPath $restoreHome).Count -gt 0) { Fail "a pasta $restoreHome já tem arquivos: escolha outra com --home ou apague-a." }
    # No volume or container of the destination project can exist: the restorre only creates, never mixes.
    foreach ($volume in 'pgdata', 'idp_data', 'seaweedfs_data', 'polaris_state', 'storage_client', 'restore_gate', 'lakebase_data') {
        $null = Invoke-Docker volume inspect "${target}_${volume}"
        if ($script:DockerExit -eq 0) { Fail "o volume ${target}_${volume} já existe: o projeto $target já tem dados. Escolha outro --project ou rode `"purge --yes`" nele." }
    }
    $existing = Invoke-Docker ps -aq --filter "label=com.docker.compose.project=$target"
    if ($existing) { Fail "já há contêineres do projeto ${target}: escolha outro --project ou rode `"purge --yes`" nele." }
    # The exclusion ledger: from a ARQUIVO (ledger-export --out), from an informed volume, or from the volume of the installation of ORIGEM (outside backup),
    # which is first exported again if PostgreSQL of it is on the air. Only this AGORA export ensures that nothing excluded has left out ("fresh").
    $ledgerMode = 'stale'
    $ledgerInDir = ''
    $ledgerInName = ''
    if ($ledgerFile) {
        if ($ledgerVolume) { Fail 'use --ledger (arquivo) ou --ledger-volume, não os dois.' }
        if (-not (Test-Path -LiteralPath $ledgerFile -PathType Leaf)) { Fail "o arquivo de ledger $ledgerFile não existe." }
        $ledgerFull = (Resolve-Path -LiteralPath $ledgerFile).ProviderPath
        $ledgerInDir = (Split-Path -Parent $ledgerFull).Replace('\', '/')
        $ledgerInName = Split-Path -Leaf $ledgerFull
        if ($ledgerInName -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { Fail "nome de arquivo de ledger inválido: $ledgerInName (use letras, dígitos, ponto, hífen e sublinhado)." }
    } elseif (-not $ledgerVolume) {
        # The "on-the-time" seal is only valid if the installation in use It is the one that generated the backup: the ledger of another installation (or other data folder) does not say what was
        # deleted from the backup, and with a backup without deletions no prefix would bar the exchange. Without the same identity nothing is exported and the ledger counts as old.
        $backupInstallation = ''
        $sourceInstallation = ''
        try { $backupInstallation = [string](Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $backupPath 'manifest.json') | ConvertFrom-Json).installation.id } catch { }
        try { $sourceInstallation = [string](Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $sourceHome 'installation.json') | ConvertFrom-Json).installationId } catch { }
        if (-not $backupInstallation -or $backupInstallation -ne $sourceInstallation) {
            $shownSource = if ($sourceInstallation) { $sourceInstallation } else { 'desconhecido' }
            $shownBackup = if ($backupInstallation) { $backupInstallation } else { 'ausente no manifesto' }
            Say "Aviso: a instalação em uso ($sourceProject, id $shownSource) não é a que gerou este backup (id $shownBackup): o ledger dela não vale como `"em dia`" para ele e nada foi exportado. Vale a última exportação do volume; o restore fica FECHADO até você aceitá-la com --accept-ledger-from <data>. O ideal é restaurar com --ledger de uma cópia guardada (ledger-export --out) da instalação que gerou o backup."
        } else {
            Say "Restore: exportando o ledger de exclusão da instalação de origem ($sourceProject) antes de tudo, para nada excluído lá ficar de fora..."
            # Exports move DATACUBE_* variables from the ORIGEM installation; the restorre returns to the environment of before (the restore.sh subshell equivalent).
            $savedEnv = @{}
            foreach ($item in @(Get-ChildItem Env:DATACUBE_*)) { $savedEnv[$item.Name] = $item.Value }
            $exportProblem = Export-DeletionLedger ''
            foreach ($item in @(Get-ChildItem Env:DATACUBE_*)) { if (-not $savedEnv.ContainsKey($item.Name)) { Remove-Item "Env:\$($item.Name)" -ErrorAction SilentlyContinue } }
            foreach ($name in @($savedEnv.Keys)) { Set-Item -LiteralPath "Env:\$name" -Value $savedEnv[$name] }
            if ($exportProblem) {
                Say "Aviso: não consegui exportar o ledger da instalação de origem ($exportProblem). Vale a última exportação (a data dela aparece no motivo); o restore fica FECHADO até você aceitá-la com --accept-ledger-from <data>."
            } else {
                $ledgerMode = 'fresh'
            }
        }
        $ledgerVolume = if ($env:DATACUBE_LEDGER_VOLUME) { $env:DATACUBE_LEDGER_VOLUME } else { "${sourceProject}_ledger" }
    }

    # Everything is from the destination project ---
    $script:Project = $target
    $script:DatacubeHome = $restoreHome
    $script:Port = [int]$targetPort
    $script:PublicUrl = "http://127.0.0.1:$targetPort"
    $script:BindAddress = '127.0.0.1'
    $env:DATACUBE_LEDGER_VOLUME = "${target}_ledger"
    # Ledger of a file: it enters the volume (empty) of the restored installation itself, which becomes the origin of the ledger in the restorare.
    if ($ledgerFile) { $ledgerVolume = $env:DATACUBE_LEDGER_VOLUME }
    Say "Restaurando $backupId no projeto isolado `"$target`" (porta $targetPort, pasta $restoreHome); a instalação `"$sourceProject`" não é tocada."
    Restore-ComputeConfiguration $backupPath ''
    if (-not (Invoke-Doctor)) {
        if ($script:Hard -gt 0 -or -not $force) { exit 1 }
        Say 'Seguindo com --force: o risco de falta de memória ou disco é seu.'
    }
    New-Item -ItemType Directory -Force -Path $restoreHome, (Join-Path $restoreHome 'report') | Out-Null
    Restore-ComputeConfiguration $backupPath $restoreHome
    $planId = 'rp-' + [DateTime]::UtcNow.ToString("yyyyMMdd'T'HHmmss'Z'", [System.Globalization.CultureInfo]::InvariantCulture)
    Set-DatacubeEnvironment
    $env:DATACUBE_RESTORE_SOURCE = $backupPath.Replace('\', '/')
    $env:DATACUBE_RESTORE_REPORT_DIR = (Join-Path $restoreHome 'report').Replace('\', '/')
    $env:DATACUBE_LEDGER_SOURCE_VOLUME = $ledgerVolume
    $env:DATACUBE_RESTORE_GATE_FILE = '/var/lib/datacube/restore/gate.json'
    $ledgerExportDir = Join-Path $restoreHome 'ledger-export'
    New-Item -ItemType Directory -Force -Path $ledgerExportDir | Out-Null
    $env:DATACUBE_LEDGER_IN_DIR = if ($ledgerInDir) { $ledgerInDir } else { $ledgerExportDir.Replace('\', '/') }
    $env:DATACUBE_LEDGER_IN_NAME = $ledgerInName
    if ($keysOk) { $env:DATACUBE_BACKUP_KEYS_FILE = $keysFile.Replace('\', '/') }
    Initialize-LedgerVolume @($env:DATACUBE_LEDGER_VOLUME, $ledgerVolume)

    # --- secrets: backup (key file) or, without it, new just to install up FECHADA ---
    if ($keysOk) {
        Write-RestoreStep "extraindo as chaves do backup para $restoreHome\secrets..."
        $secrets = Join-Path $restoreHome 'secrets'
        Protect-SecretsDirectory $secrets
        # -C normal bars: the tar that comes first in PATH (Windows or Git Bash) understands both forms just like this.
        $destination = $restoreHome.Replace('\', '/')
        $null = Invoke-TarIn (Split-Path -Parent $keysFile) @('-xf', (Split-Path -Leaf $keysFile), '-C', $destination, 'secrets')
        if ($script:TarExit -ne 0) { Fail 'não consegui extrair as chaves do arquivo de chaves.' }
        # DAT-302: Only the contents, for a common file. Extracting the input would let a link from the package point to another person's file.
        $installationText = (@(Invoke-TarIn $backupPath @('-xOf', 'config.tar', 'installation.json')) -join "`n")
        if ($script:TarExit -ne 0) { Fail 'não consegui ler o installation.json do backup.' }
        if ($installationText -notmatch '"installationId"') { Fail 'o installation.json do backup não é um arquivo válido.' }
        [IO.File]::WriteAllText((Join-Path $restoreHome 'installation.json'), $installationText, (New-Object Text.UTF8Encoding $false))
        foreach ($needed in 'pg_superuser_password', 'app_database_url', 'admin_database_url', 'polaris_root_secret', 's3_iam.json', 'dex_config', 'secret_key', 'runtime_signing_key', 'system_password', 'system_database_url', 'f2_initialized') {
            if (-not (Test-Path -LiteralPath (Join-Path $secrets $needed))) { Fail "o arquivo de chaves não tem o segredo $needed" }
        }
    } else {
        Fail 'Restore recusado: SEM o arquivo de chaves. Recupere o .keys.tar original; nenhum IdP ou cofre substituto será criado.'
    }
    if ($script:LakebaseManaged) {
        foreach ($needed in 'lakebase_superuser_password', 'lakebase_admin_password', 'lakebase_admin_url', 'lakebase_initialized', 'lakebase_globals.sql') {
            if (-not (Test-Path -LiteralPath (Join-Path $secrets $needed))) { Fail 'arquivo de chaves Datacube Database incompleto; nenhuma identidade substituta será criada.' }
        }
        Initialize-LakebaseSecrets
    }

    Write-RestoreStep 'construindo a imagem da API...'
    # Browser restoration: Never generate another CA if the bookmark exists and some key is missing.
    Initialize-BrowserIdentity -RestoreMode
    if ($script:ReleaseMode) { Install-ReleaseImages } else {
        $null = Invoke-ComposeQuiet build --quiet api dispatcher gateway idp egress egress-notifications egress-git dashboard-renderer
        if ($script:ComposeExit -ne 0) { Fail 'falha ao construir a imagem da API (rode "docker compose build api" para ver o motivo).' }
    }
    Initialize-F2Files
    $id = Invoke-Docker image inspect datacube-api:local --format '{{.Id}}'
    $env:DATACUBE_API_IMAGE_ID = ([string]($id | Select-Object -First 1)).Trim()

    # --- gate closed before any traffic service goes up ---
    $gateKeys = if ($keysOk) { 'ok' } else { 'missing' }
    $null = Invoke-ComposeQuiet run --rm -T --no-deps restore-finish gate-init --keys $gateKeys --plan $planId
    if ($script:ComposeExit -ne 0) { Fail 'não consegui criar o portão de tráfego fechado.' }
    if ($ledgerFile) {
        Write-RestoreStep "carregando o ledger de exclusão do arquivo $ledgerInName..."
        # Purge preserves the ledger volume. Reusing the project requires a matching ledger.
        Invoke-Compose run --rm -T --no-deps restore ledger-load
        if ($script:ComposeExit -ne 0) { Fail "não consegui carregar o arquivo de ledger. Se o volume ${target}_ledger ficou de um restore anterior com OUTRO ledger (o purge o mantém de propósito), apague-o com: docker volume rm ${target}_ledger" }
    }
    Write-RestoreStep 'subindo o PostgreSQL novo (vazio)...'
    Invoke-Compose up -d --wait --wait-timeout 300 postgres
    if ($script:ComposeExit -ne 0) { Fail 'o PostgreSQL não ficou saudável (veja "datacube logs postgres").' }
    if ($script:LakebaseManaged) {
        Invoke-Compose up -d --wait --wait-timeout 300 lakebase
        if ($script:ComposeExit -ne 0) { Fail 'o PostgreSQL Datacube Database novo não ficou saudável; tráfego continua fechado.' }
    }
    if ($keysOk) {
        Write-RestoreStep 'restaurando o PostgreSQL (papéis, datacube e polaris)...'
        Invoke-Compose run --rm -T --no-deps restore restore-db
        if ($script:ComposeExit -ne 0) { Fail 'a restauração do PostgreSQL falhou (veja a mensagem acima).' }
        $null = Invoke-ComposeQuiet run --rm -T --no-deps restore-finish gate-resolve database
    }
    Write-RestoreStep 'aplicando as migrations, habilitando o login da aplicação e preparando o banco do Polaris...'
    Invoke-Compose run --rm -T bootstrap
    if ($script:ComposeExit -ne 0) { Fail 'o bootstrap falhou (veja a mensagem acima).' }
    if ($keysOk) {
        Write-RestoreStep 'restaurando o SeaweedFS, o estado do Polaris e a credencial do publicador...'
        Invoke-Compose run --rm -T --no-deps restore restore-volumes
        if ($script:ComposeExit -ne 0) { Fail 'a restauração dos volumes falhou (veja a mensagem acima).' }
        Invoke-Compose run --rm -T --no-deps idp-verify
        if ($script:ComposeExit -ne 0) { Fail 'integridade do banco Dex recusada; tráfego permanece fechado.' }
        $null = Invoke-ComposeQuiet run --rm -T --no-deps restore-finish gate-resolve storage
    }
    $null = Invoke-Docker pull python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49
    if ($script:DockerExit -ne 0) { Fail 'não foi possível obter a imagem fixada do worker' }
    # DAT-110: Runtime node-22 of Functions in TypeScript. Without it only these Functions fail; the rest of the installation follows.
    $null = Invoke-Docker pull node@sha256:48e4b67d85f87bd551df43704e24d252f56cc5f8e9718841aace50f19948f0f9
    if ($script:DockerExit -ne 0) { Say 'Aviso: não consegui baixar o runtime node-22 (Functions em TypeScript ficam indisponíveis até o próximo datacube up).' }
    Invoke-Compose run --rm -T --no-deps runtime-init
    if ($script:ComposeExit -ne 0) { Fail 'preparo do runtime falhou' }
    Invoke-Compose run --rm -T --no-deps runtime-register
    if ($script:ComposeExit -ne 0) { Fail 'registro do runtime falhou' }
    Write-RestoreStep 'preparando o realm do Polaris...'
    Invoke-Compose run --rm -T polaris-bootstrap
    if ($script:ComposeExit -ne 0) { Fail 'o preparo do realm do Polaris falhou (veja a mensagem acima).' }
    Write-RestoreStep 'subindo os demais serviços (a API responde 503 enquanto o portão estiver fechado)...'
    Invoke-ComposeUpAll
    if ($script:ComposeExit -ne 0) { Fail 'os serviços não ficaram saudáveis (veja "datacube status" e "datacube logs").' }
    Write-RestoreStep 'preparando o catálogo do Polaris e a credencial do publicador...'
    Invoke-Compose run --rm -T storage-init
    if ($script:ComposeExit -ne 0) { Fail 'o storage-init falhou (veja a mensagem acima).' }

    $finishCode = 1
    if ($keysOk) {
        Write-RestoreStep 'conferindo o banco, verificando e reaplicando o ledger de exclusão e reconciliando o catálogo lógico com o físico...'
        $finishArgs = @('--manifest', '/var/lib/datacube/restore/manifest.json', '--ledger-dir', '/ledger-source', '--report-dir', '/var/lib/datacube/restore', '--plan', $planId, '--ledger-mode', $ledgerMode)
        if ($acceptLedgerFrom) { $finishArgs += @('--accept-ledger-from', $acceptLedgerFrom) }
        Invoke-Compose run --rm -T --no-deps restore-finish finish @finishArgs
        $finishCode = $script:ComposeExit
        Invoke-Compose run --rm -T --no-deps restore report-export
        if ($finishCode -eq 0 -and -not $ledgerFile) {
            Invoke-Compose run --rm -T --no-deps restore ledger-copy
            if ($script:ComposeExit -ne 0) { Say 'Aviso: não consegui copiar o ledger para o volume da instalação restaurada; o próximo backup o exporta do banco.' }
        }
    }

    Say ''
    if ($finishCode -eq 0) {
        $ready = $false
        for ($n = 0; $n -lt 30; $n++) {
            if (Test-ApiReady) { $ready = $true; break }
            Start-Sleep -Seconds 2
        }
        if (-not $ready) { Fail "o portão abriu, mas a API não ficou pronta em 60 segundos (veja `"datacube logs api`" com DATACUBE_PROJECT=$target)." }
        Say "Restauração CONCLUÍDA: tráfego ABERTO em http://127.0.0.1:$targetPort (projeto $target)."
        Say "  relatório de reconciliação: $restoreHome\report\reconciliation-report.json"
        Say "  a instalação em uso ($sourceProject) não foi tocada; esta é isolada (volumes ${target}_*, segredos em $restoreHome\secrets)."
        return
    }
    Say "Restauração INCOMPLETA: o tráfego continua FECHADO em http://127.0.0.1:$targetPort (a API responde 503 e diz por quê)."
    Invoke-Compose run --rm -T --no-deps restore-finish gate-show
    Say "Projeto $target mantido para diagnóstico. Para descartar: defina DATACUBE_PROJECT=$target e DATACUBE_HOME=$restoreHome e rode datacube purge --yes"
    exit 1
}
