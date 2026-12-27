# datacube backup ? ledger-export (DAT-35, Windows). Read by datacube.ps1 (dot-source), which has already defined Say, Fail, Invoke-Compose, Set-DatacubeEnvironment,
# Test-ApiReady and the variables $Project, $DatacubeHome, $Port and $Out. Mirror backup.sh (same rules and texts). This file only orchestrates tests: stop writing and restart.
# work (pg_dump, cold copy, manifesto, keys) is the tool that runs within the `backup` service of Compose (compose\config\backup-tool.sh).
#
# Barrier, in order: (1) for those who write (depatcher and worker, if any, and API) and expect each one to finish for real without forcing: the API closes
# the ongoing requests, including the snapshot commit, and exits with code 0; If `stop` fails, the service stays in the air or he has to be killed by force,
# backup is refused because a snapshot commit may be in doubt. (2) for Polaris and SeaweedFS (copy FRIA), refusing if any is killed by force
# (SIGKILL). (3) the tool waits for PostgreSQL to run out of open transaction and only then copies. Backup never runs next to the worker. Finished, or
# failing, the CLI goes up all over again (finally) and tells the truth if it doesn't even succeed.

# The external volumes of the ledger (the installation and the source of the restor) are created here: Compose does not create external volume, and it survives the purge.
function Initialize-LedgerVolume([string[]]$Names) {
    foreach ($name in $Names) {
        if (-not $name) { continue }
        $null = Invoke-Docker volume inspect $name
        if ($script:DockerExit -ne 0) { $null = Invoke-Docker volume create $name }
    }
}

# Operation lock: a backup or an up at a time in this folder. The file is open without sharing until the end of the process (DeleteOnClose): if the
# process dies, Windows releases the lock and deletes the file itself, then there is no old lock.
$script:OperationLock = $null
function Enter-OperationLock([string]$Name) {
    New-Item -ItemType Directory -Force -Path $DatacubeHome | Out-Null
    # A live F1 gate in this folder recreates the API and runs backup: up and backup wait (the backup that the gate itself calls follows; see gate.ps1).
    Assert-NoGateRunning
    $path = Join-Path $DatacubeHome '.operacao.lock'
    try {
        $script:OperationLock = New-Object System.IO.FileStream($path, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None, 4096, [System.IO.FileOptions]::DeleteOnClose)
    } catch {
        Fail "há outra operação do Datacube em andamento nesta pasta ($DatacubeHome): espere terminar. Se nenhuma estiver rodando e esta mensagem continuar, apague $path."
    }
    $bytes = $Utf8NoBom.GetBytes("$Name $PID")
    $script:OperationLock.Write($bytes, 0, $bytes.Length)
    $script:OperationLock.Flush()
}
function Exit-OperationLock {
    if ($null -ne $script:OperationLock) { $script:OperationLock.Dispose(); $script:OperationLock = $null }
}

function Test-ServiceRunning([string]$Service) {
    $ids = @(Invoke-ComposeQuiet ps -q $Service) | Where-Object { $_ }
    return (@($ids).Count -gt 0)
}

# For a service and check. Return $null when it is finished as it should, or the text of the problem (without leaving: caller restarts everything).
#   $Strict (API, worker): any output code other than 0 refuses, because an ongoing operation may be in doubt.
#   without $Strict (Polaris, SeaweedFS): only code 137 (SIGKILL, including memory loss) refuses cold copy; JVM, for example, leaves with 143 on SIGTERM.
function Stop-ServiceCleanly([string]$Service, [bool]$Strict) {
    $id = @(Invoke-ComposeQuiet ps -a -q $Service) | Where-Object { $_ } | Select-Object -First 1
    $timeout = if ($env:DATACUBE_BARRIER_STOP_TIMEOUT) { $env:DATACUBE_BARRIER_STOP_TIMEOUT } else { '60' }
    $null = Invoke-ComposeQuiet stop -t $timeout $Service
    if ($script:ComposeExit -ne 0) { return "não consegui parar o serviço $Service (o docker compose stop falhou). Nada foi copiado; os serviços serão reiniciados." }
    if (Test-ServiceRunning $Service) { return "o serviço $Service continua no ar depois do stop. Nada foi copiado; os serviços serão reiniciados." }
    if ($id) {
        $raw = Invoke-Docker inspect -f '{{.State.ExitCode}}' ([string]$id)
        $code = if ($raw) { ([string]($raw | Select-Object -First 1)).Trim() } else { '0' }
        if ($Strict -and $code -ne '0') { return "o serviço $Service não terminou limpo (código $code): uma operação em curso, como um commit de snapshot, pode estar em dúvida. Nada foi copiado; os serviços serão reiniciados. Tente de novo." }
        if (-not $Strict -and $code -eq '137') { return "o serviço $Service foi morto à força (código 137) em vez de parar: os arquivos dele podem estar no meio de uma gravação e a cópia fria não vale. Nada foi copiado; os serviços serão reiniciados. Tente de novo." }
    }
    return $null
}

function Get-BackupDirectories {
    $dir = if ($env:DATACUBE_BACKUP_DIR) { $env:DATACUBE_BACKUP_DIR } else { Join-Path $DatacubeHome 'backups' }
    $keys = if ($env:DATACUBE_BACKUP_CHAVES_DIR) { $env:DATACUBE_BACKUP_CHAVES_DIR } else { Join-Path $DatacubeHome 'backup-keys' }
    return @{ Backup = $dir; Keys = $keys }
}

# The key folder is new (created here only from the current user), or already exists and only has backup keys from this CLI. A folder with other files (for example your
# document folder) is refused: CLI does not touch the permissions of a folder that is not just its own. In new or empty folder, ACL is left with only the current user.
# Returns $null when the folder serves, or the text of the problem.
function Initialize-KeysDirectory([string]$Dir) {
    if (Test-Path -LiteralPath $Dir) {
        $items = @(Get-ChildItem -Force -LiteralPath $Dir)
        $others = @($items | Where-Object { $_.Name -notmatch '^bk-[A-Za-z0-9_.:-]+\.keys\.tar(\.sha256)?$' })
        if ($others.Count -gt 0) { return "a pasta das chaves ($Dir) já existe e tem arquivos que não são chaves de backup (por exemplo: $($others[0].Name)). Escolha uma pasta nova ou vazia com --keys-dir." }
        # Empty or only with backup keys from this CLI: it is ours, so it is only from the current user (the new ACL also goes for the files that are already in it).
        Protect-SecretsDirectory $Dir
    } else {
        Protect-SecretsDirectory $Dir
    }
    return $null
}

# DAT-303: The backup package has the data and cannot inherit ACL from the folder (in Windows, the container chmod does not change ACL from NTFS). New, empty folder
# or only with CLI (bk-*) backups is left only with the current user, such as the key. Folder with other files (e.g. document folder) is not ours: CLI does not
# changes her permissions and warns. Returns nothing; the warning goes to the screen.
function Initialize-BackupDirectory([string]$Dir) {
    if (Test-Path -LiteralPath $Dir) {
        $others = @(Get-ChildItem -Force -LiteralPath $Dir | Where-Object { $_.Name -notmatch '^bk-[A-Za-z0-9_.:-]+$' })
        if ($others.Count -gt 0) {
            Write-Host "aviso: a pasta dos backups ($Dir) já tem outros arquivos (por exemplo: $($others[0].Name)); as permissões dela não foram mudadas. Os pacotes de backup herdam o acesso desta pasta. Use uma pasta nova com --dir para que fique só com o seu usuário."
            return
        }
    }
    Protect-SecretsDirectory $Dir
}

function Resolve-FullPath([string]$Path) { return $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path) }

# Exports the delete ledger. Returns $null if it worked, or the text of the problem (caller decides whether to quit or follow).
function Export-DeletionLedger([string]$OutFile) {
    if (-not (Test-Path -LiteralPath (Join-Path $DatacubeHome 'installation.json'))) { return "não há instalação em $DatacubeHome (rode `"up`" antes)" }
    $dirs = Get-BackupDirectories
    $keysDir = Resolve-FullPath $dirs.Keys
    $keysProblem = Initialize-KeysDirectory $keysDir
    if ($keysProblem) { return $keysProblem }
    Initialize-BackupDirectory (Resolve-FullPath $dirs.Backup)
    Set-DatacubeEnvironment
    $env:DATACUBE_BACKUP_DIR = (Resolve-FullPath $dirs.Backup).Replace('\', '/')
    $env:DATACUBE_BACKUP_CHAVES_DIR = $keysDir.Replace('\', '/')
    # --out: a copy of the ledger outside the Docker, to store next to the keys (the volume only lives on this machine).
    $outDir = Join-Path $DatacubeHome 'ledger-export'
    $env:DATACUBE_LEDGER_OUT_NAME = ''
    if ($OutFile) {
        $full = Resolve-FullPath $OutFile
        $outDir = Split-Path -Parent $full
        $name = Split-Path -Leaf $full
        if ($name -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { return "nome de arquivo de ledger inválido: $name (use letras, dígitos, ponto, hífen e sublinhado)" }
        $env:DATACUBE_LEDGER_OUT_NAME = $name
    }
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
    $env:DATACUBE_LEDGER_OUT_DIR = (Resolve-Path -LiteralPath $outDir).ProviderPath.Replace('\', '/')
    if (-not (Test-ServiceRunning 'postgres')) { return 'o PostgreSQL não está no ar (rode "up")' }
    # Out-Host: the output of the composite goes to the screen; without it it would become part of the value returned and the "problem" would never be null.
    Invoke-Compose run --rm -T --no-deps backup ledger-export | Out-Host
    if ($script:ComposeExit -ne 0) { return "a exportação do ledger falhou (código $($script:ComposeExit))" }
    return $null
}

function Invoke-LedgerExport {
    if ($Rest.Count -gt 0) { Fail "opção desconhecida para ledger-export: $($Rest[0])" }
    Write-GateLeftoverWarning
    $problem = Export-DeletionLedger $Out
    if ($problem) { Fail $problem }
}

function Invoke-Backup {
    $outDirOption = $null; $keysOption = $null
    for ($i = 0; $i -lt $Rest.Count; $i++) {
        switch ($Rest[$i]) {
            '--dir' { if ($i + 1 -ge $Rest.Count) { Fail '--dir precisa de uma pasta' }; $i++; $outDirOption = $Rest[$i] }
            '--keys-dir' { if ($i + 1 -ge $Rest.Count) { Fail '--keys-dir precisa de uma pasta' }; $i++; $keysOption = $Rest[$i] }
            default { Fail "opção desconhecida para backup: $($Rest[$i])" }
        }
    }
    if ($outDirOption) { $env:DATACUBE_BACKUP_DIR = $outDirOption }
    if ($keysOption) { $env:DATACUBE_BACKUP_CHAVES_DIR = $keysOption }
    if (-not ((Test-Path -LiteralPath (Join-Path $DatacubeHome 'installation.json')) -and (Test-Path -LiteralPath (Join-Path $DatacubeHome 'secrets\pg_superuser_password')))) { Fail "não há instalação em $DatacubeHome (rode `"up`" antes)" }
    Write-GateLeftoverWarning
    $dirs = Get-BackupDirectories
    # Keep the key and data directories separate. Resolve both paths before creating the key directory.
    Initialize-BackupDirectory (Resolve-FullPath $dirs.Backup)
    $backupDir = (Resolve-Path -LiteralPath $dirs.Backup).ProviderPath.TrimEnd('\')
    $keysDir = (Resolve-FullPath $dirs.Keys).TrimEnd('\')
    if (($backupDir + '\').StartsWith($keysDir + '\', [System.StringComparison]::OrdinalIgnoreCase)) { Fail "a pasta do backup ($backupDir) não pode ficar dentro da pasta das chaves ($keysDir): as chaves ficam num domínio separado." }
    if (($keysDir + '\').StartsWith($backupDir + '\', [System.StringComparison]::OrdinalIgnoreCase)) { Fail "a pasta das chaves ($keysDir) não pode ficar dentro da pasta do backup ($backupDir): as chaves nunca entram no pacote de dados." }
    $keysProblem = Initialize-KeysDirectory $keysDir
    if ($keysProblem) { Fail $keysProblem }
    Set-DatacubeEnvironment
    Initialize-LakebaseSecrets -ExistingOnly
    if ($script:LakebaseManaged -and -not (Test-ServiceRunning 'lakebase')) { Fail 'Datacube Database não está no ar; execute up antes do backup. Nenhum serviço foi parado.' }
    $env:DATACUBE_BACKUP_DIR = $backupDir.Replace('\', '/')
    $env:DATACUBE_BACKUP_CHAVES_DIR = $keysDir.Replace('\', '/')
    $ledgerOut = Join-Path $DatacubeHome 'ledger-export'
    New-Item -ItemType Directory -Force -Path $ledgerOut | Out-Null
    $env:DATACUBE_LEDGER_OUT_DIR = (Resolve-Path -LiteralPath $ledgerOut).ProviderPath.Replace('\', '/')
    $env:DATACUBE_LEDGER_OUT_NAME = ''
    Remove-Item Env:\DATACUBE_HOST_UID -ErrorAction SilentlyContinue
    Remove-Item Env:\DATACUBE_HOST_GID -ErrorAction SilentlyContinue
    if (-not (Test-ServiceRunning 'postgres')) { Fail 'o PostgreSQL não está no ar (rode "up")' }
    $id = 'bk-' + [DateTime]::UtcNow.ToString("yyyyMMdd'T'HHmmss'Z'", [System.Globalization.CultureInfo]::InvariantCulture) + '-' + (New-RandomHex).Substring(0, 4)
    $env:DATACUBE_BACKUP_ID = $id
    if (-not $env:DATACUBE_API_IMAGE_ID) {
        $imageId = Invoke-Docker image inspect datacube-api:local --format '{{.Id}}'
        $env:DATACUBE_API_IMAGE_ID = if ($imageId) { ([string]($imageId | Select-Object -First 1)).Trim() } else { '' }
    }

    Enter-OperationLock 'backup'
    $script:Stopped = $false
    $script:RestartFailed = $false
    $result = 0
    try {
        Say "Backup ${id}: parando a escrita (API e, se houver, worker e despachante)..."
        $script:Stopped = $true
        foreach ($svc in 'dispatcher', 'worker', 'api') {
            if (Test-ServiceRunning $svc) {
                $problem = Stop-ServiceCleanly $svc $true
                if ($problem) { [Console]::Error.WriteLine("datacube: $problem"); $result = 1; break }
            }
        }
        if ($result -eq 0 -and (Test-ServiceRunning 'worker')) {
            Say 'O worker ainda está no ar: o backup nunca roda junto dele.'
            $result = 1
        }
        if ($result -eq 0) {
            $liveWorkers = Invoke-Docker ps -q --filter 'label=datacube.managed=1' --filter "label=datacube.worker=$Project-compact"
            if ($script:DockerExit -ne 0 -or $liveWorkers) { Say 'Worker dinâmico ainda no ar ou consulta falhou: backup recusado.'; $result = 1 }
        }
        if ($result -eq 0 -and (Test-ServiceRunning 'api')) {
            Say 'A API ainda está no ar: sem parar a escrita não há backup consistente.'
            $result = 1
        }
        if ($result -eq 0) {
            Say 'Parando o Polaris e o SeaweedFS (cópia fria)...'
            foreach ($svc in 'idp', 'polaris', 'seaweedfs') {
                if (Test-ServiceRunning $svc) {
                    $problem = Stop-ServiceCleanly $svc $false
                    if ($problem) { [Console]::Error.WriteLine("datacube: $problem"); $result = 1; break }
                }
            }
        }
        if ($result -eq 0) {
            Invoke-Compose run --rm -T --no-deps backup backup
            $result = $script:ComposeExit
        }
    } finally {
        # Failed, Ctrl+C or success: services come back anyway and the lock is loose.
        if ($script:Stopped) {
            $script:Stopped = $false
            Say 'Reiniciando os serviços...'
            Invoke-ComposeUpAll
            if ($script:ComposeExit -ne 0) {
                $script:RestartFailed = $true
                [Console]::Error.WriteLine('datacube: ATENÇÃO: os serviços NÃO subiram de novo. Rode "datacube up" (ou veja "datacube logs").')
            } elseif ($script:ComposeRecovered) {
                Say 'A religação demorou (o proxy do Docker estava lento), mas todos os serviços voltaram.'
            }
        }
        Exit-OperationLock
    }
    if ($result -ne 0) {
        if ($script:RestartFailed) { Fail "o backup falhou (código $result), nada foi mantido e os serviços NÃO voltaram sozinhos: rode `"datacube up`"." }
        Fail "o backup falhou (código $result); nada foi mantido e os serviços foram reiniciados."
    }
    if ($script:RestartFailed) {
        # DAT-154: valid package, only reconnect failed. Code 3 (the 1 remains "backup failed").
        Say "Backup $id FEITO e válido: pacote de dados $backupDir\$id e chaves $keysDir\$id.keys.tar."
        [Console]::Error.WriteLine('datacube: o backup foi gerado, mas a religação dos serviços demorou/falhou. O pacote NÃO está comprometido. Rode "datacube up" para religar (código de saída 3).')
        exit 3
    }
    Say ''
    Say "Backup $id concluído."
    Say "  pacote de dados:   $backupDir\$id"
    Say "  arquivo de chaves: $keysDir\$id.keys.tar"
    Say 'Guarde o arquivo de chaves FORA desta máquina e longe do pacote: sem ele o restore não abre.'
    Say 'Guarde também uma cópia do ledger de exclusão junto das chaves (o volume dele só existe nesta máquina): datacube ledger-export --out <arquivo>'
    Say "Para restaurar (sempre num projeto isolado): datacube restore $backupDir\$id"
}
