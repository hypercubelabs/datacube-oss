# datacube gate f1?f2 (DAT-37 and DAT-52; f2 changes test folder, Compose complement and script steps; see gate.sh): the F1 gate against the local installation that is already in the air. Read by datacube.ps1 (". gate.ps1"), which has already defined Say, Fail,
# Invoke-Compose, Invoke-Docker, Set-DatacubeEnvironment, Test-ApiReady, New-RandomHex and the variables $DatacubeHome, $Project, $Port, $RepoDir, $DistDir and $ScriptDir.
# gate.sh mirror (same rules and texts): only orchestrates tests. Creates test volumes, connects the API to a test token emitter, runs the test code\f1 in a test
# container (CLI continues without Node) and ultimately erases what you created. Options, variables and the known limit (during the gate window the API accepts the
# test emitter for any tenant: see gate.sh header. Here nothing depends on PowerShell modules (Get-FileHash, Select-String): powershell.exe 5.1 that inherits
# PSModulePath from a pwsh 7 does not load them; Only .NET and the native commands of PowerShell itself.

$script:GateImage = 'datacube-portao-teste'
$script:GateRuntimeAdapter = 'adapters\engines\python-sandbox\adapter.json'
$script:GateDuckdbDir = 'adapters\engines\duckdb'
$script:GateCode = 'datacube-gate-code'
$script:GateState = 'datacube-gate-state'
$script:GateShared = 'datacube-gate-shared'
$script:GateVault = 'datacube-gate-vault'
$script:GateWorker = 'datacube-gate-worker'
# Gate's own exclusion Ledger (see gate.sh): the installation's is never passed to backup, ledger-export or the gate's restor.
$script:GateLedger = 'datacube-gate-ledger'
$script:GateCounter = 0
$script:GateAttached = $false
$script:GateDirty = $false
$script:GateFailed = $false
$script:GateKeep = $false
$script:GateSkipC = $false
$script:GateSkippedC = ''
$script:GateForce = $false
$script:GateRound = ''
$script:GateReport = ''
$script:GateDir = ''
$script:GateCli = ''
$script:GateRestored = ''
$script:GateInstallLedger = ''
$script:GateCliLedger = ''
$script:GateLock = $null
$script:GateCompleted = $false
$script:GateDouble = $false
$script:GateSha = ''
$script:GateTree = ''

function Show-GateUsage {
    Say 'uso: datacube gate f1 --lite | --suite [--report-dir PASTA] [--keep] [--skip-c] [--force]   (--force vai ao restore do passo c; ou: datacube gate f1 --clean)'
    Say '     datacube gate f2 --lite | --suite ...   (portão da F2, DAT-52: mesmas opções)'
    Say '  --lite    roteiro de uns 15 minutos contra a instalação que está no ar: (a) quem lê o quê, (b) matar o worker, (c) backup e restore'
    Say '  --suite   suíte de aceite completa (a que a CI roda); usa mais memória e tempo'
}

# SHA-256 of a lowercase file, with only .NET (Get-FileHash lives in a module that powershell.exe 5.1 may not load).
function Get-GateFileSha256([string]$Path) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($Path)
        try { $bytes = $sha.ComputeHash($stream) } finally { $stream.Dispose() }
    } finally {
        $sha.Dispose()
    }
    return (($bytes | ForEach-Object { $_.ToString('x2') }) -join '')
}

# Normalized absolute path (or '' if not to solve it).
function Get-GateFullPath([string]$Path) {
    try { return [System.IO.Path]::GetFullPath($Path) } catch { return '' }
}

# Does the file have this text? And in what line does it appear first (0 = not appear)? Without Select-String.
function Test-GateFileContains([string]$Path, [string]$Text) {
    return ([System.IO.File]::ReadAllText($Path, $Utf8NoBom).IndexOf($Text, [System.StringComparison]::Ordinal) -ge 0)
}
function Get-GateFileLine([string]$Path, [string]$Text) {
    $lines = [System.IO.File]::ReadAllLines($Path, $Utf8NoBom)
    for ($i = 0; $i -lt $lines.Length; $i++) { if ($lines[$i].IndexOf($Text, [System.StringComparison]::Ordinal) -ge 0) { return ($i + 1) } }
    return 0
}

# LISTA FECHADA of the two variables that change what CLI runs (see gate_check_environment in gate.sh). Call at the beginning of every command.
function Test-GateEnvironment {
    if ($env:DATACUBE_COMPOSE_EXTRA) {
        $allowed = Get-GateFullPath (Join-Path $DistDir 'compose\gate\f1.yaml')
        $given = Get-GateFullPath $env:DATACUBE_COMPOSE_EXTRA
        $allowedF2 = Get-GateFullPath (Join-Path $DistDir 'compose/gate/f2.yaml')
        if (-not $given -or ($given -ine $allowed -and $given -ine $allowedF2)) {
            Fail "DATACUBE_COMPOSE_EXTRA só aceita o complemento do portão ($allowed); recebi outro caminho. Remova a variável: Remove-Item Env:\DATACUBE_COMPOSE_EXTRA"
        }
        [Console]::Error.WriteLine('datacube: AVISO: DATACUBE_COMPOSE_EXTRA ativa (complemento do portão da F1): a API confia num emissor de TESTE. Se não há um portão em andamento, remova a variável: Remove-Item Env:\DATACUBE_COMPOSE_EXTRA')
    }
    if ($env:DATACUBE_GATE_CLI) {
        $own = Get-GateFullPath (Join-Path $ScriptDir 'datacube.ps1')
        $given = Get-GateFullPath $env:DATACUBE_GATE_CLI
        $allowedCli = @($own, (Get-GateFullPath (Join-Path $DistDir 'test\fixtures\stub-cli-win\datacube.ps1')), (Get-GateFullPath (Join-Path $DistDir 'test\fixtures\stub-cli-sem-backup-win\datacube.ps1')))
        if (-not $given -or -not ($allowedCli | Where-Object { $_ -ieq $given })) {
            Fail 'DATACUBE_GATE_CLI só aceita este datacube.ps1 (ou os dublês de distribution\test\fixtures); recebi outro programa. Remova a variável: Remove-Item Env:\DATACUBE_GATE_CLI'
        }
        if ($given -ine $own) {
            [Console]::Error.WriteLine("datacube: AVISO: DATACUBE_GATE_CLI aponta para um dublê de teste ($($env:DATACUBE_GATE_CLI)): backup e restore do portão NÃO são os de verdade.")
        }
    }
}

function Get-GateNodeRef {
    $lock = [System.IO.File]::ReadAllText((Join-Path $DistDir 'lock\images.lock.json'), $Utf8NoBom) | ConvertFrom-Json
    return [string](@($lock.images | Where-Object { $_.name -eq 'node' })[0].ref)
}

# Image of sandbox Python runtime, fixed by the digest in adapter.json: the gate dispatcher creates the sandbox containers with ELA. Without the image in Docker the
# container is not born and every run ends in 503 (dependency_unavailable).
function Get-GateRuntimeImage {
    $adapter = [System.IO.File]::ReadAllText((Join-Path $RepoDir $script:GateRuntimeAdapter), $Utf8NoBom) | ConvertFrom-Json
    $image = [string]$adapter.runtime.image
    if ($image -notmatch '^python@sha256:[a-f0-9]{64}$') { return '' }
    return $image
}

# DuckDB library tree (DAT-39), fixed to the adapter.json of the engine: the Dockerfile of the test image receives it as DUCKDB_TREE and refuses an installation that does not crash.
function Get-GateDuckdbTree {
    $adapter = [System.IO.File]::ReadAllText((Join-Path $RepoDir (Join-Path $script:GateDuckdbDir 'adapter.json')), $Utf8NoBom) | ConvertFrom-Json
    $tree = [string]$adapter.runtime.libs.treeDigest
    if ($tree -notmatch '^sha256:[a-f0-9]{64}$') { return '' }
    return $tree
}

# Test image cache key: changes when the Dockerfile, adapter locks or what the DuckDB engine delivers to the image (lock, installer, tree) change.
function Get-GateImageKey {
    $files = @(
        (Join-Path $DistDir 'ci\armazenamento\Dockerfile'),
        (Join-Path $RepoDir 'adapters\engines\iceberg-publisher\requirements.lock'),
        (Join-Path $RepoDir 'adapters\engines\iceberg-publisher\requirements-test.lock'),
        (Join-Path $RepoDir (Join-Path $script:GateDuckdbDir 'requirements.lock')),
        (Join-Path $RepoDir (Join-Path $script:GateDuckdbDir 'install_libs.py')),
        (Join-Path $RepoDir (Join-Path $script:GateDuckdbDir 'adapter.json')))
    $text = ($files | ForEach-Object { if (Test-Path -LiteralPath $_) { Get-GateFileSha256 $_ } else { '-' } }) -join ':'
    # Summarize the set (each hash has 64 characters: cutting the text in 40 let only Dockerfile's count in key).
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($text)) } finally { $sha.Dispose() }
    return ((($bytes | ForEach-Object { $_.ToString('x2') }) -join '')).Substring(0, 40)
}

# The commit and the tree on which the gate turned: the evidence is only for that commit, and only if the tree was clean.
function Get-GateSource {
    $script:GateSha = ''
    if (Get-Command git -ErrorAction SilentlyContinue) {
        $sha = & git -C $RepoDir rev-parse --short=12 HEAD 2>$null
        if ($LASTEXITCODE -eq 0 -and $sha) { $script:GateSha = ([string]($sha | Select-Object -First 1)).Trim() }
    }
    if (-not $script:GateSha) {
        $script:GateSha = 'desconhecido'
        $script:GateTree = 'sem git: não dá para saber se a árvore estava limpa'
        return
    }
    $dirty = & git -C $RepoDir status --porcelain 2>$null
    $script:GateTree = if ($dirty) { 'ÁRVORE COM ALTERAÇÕES NÃO COMMITADAS: o resultado não vale para o commit' } else { 'árvore limpa' }
}

# --- locks: one gate at a time, and never next to an up or a backup in this folder --------------------------------------------------------

# The file is open without sharing until the end of the process (DeleteOnClose), as the operation lock: if the process dies, Windows will loose.
function Enter-GateLock {
    New-Item -ItemType Directory -Force -Path $DatacubeHome | Out-Null
    # up and backup hold .operacao.lock (backup.ps1); the gate recreates the API and cannot compete with them.
    $busy = Join-Path $DatacubeHome '.operacao.lock'
    try {
        $probe = New-Object System.IO.FileStream($busy, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        $probe.Dispose()
    } catch [System.IO.FileNotFoundException] {
        # without operating lock: free
    } catch {
        Fail "há outra operação do Datacube em andamento nesta pasta ($DatacubeHome): espere terminar antes de rodar o portão."
    }
    $path = Join-Path $DatacubeHome '.gate.lock'
    try {
        $script:GateLock = New-Object System.IO.FileStream($path, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None, 4096, [System.IO.FileOptions]::DeleteOnClose)
    } catch {
        Fail "já há um portão da F1 em andamento nesta pasta ($DatacubeHome): espere terminar. Se nenhum estiver rodando e esta mensagem continuar, apague $path."
    }
    $bytes = $Utf8NoBom.GetBytes("gate $PID")
    $script:GateLock.Write($bytes, 0, $bytes.Length)
    $script:GateLock.Flush()
}
function Exit-GateLock {
    if ($null -ne $script:GateLock) { $script:GateLock.Dispose(); $script:GateLock = $null }
}

# Called by up and backup (Enter-OperationLock): with a live gate in this folder they wait. The backup that the gate itself calls is his son
# (DATACUBE_LOCK_HOLDER = gate process, still alive) and follows.
function Assert-NoGateRunning {
    $path = Join-Path $DatacubeHome '.gate.lock'
    try {
        $probe = New-Object System.IO.FileStream($path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        $probe.Dispose()
        return
    } catch [System.IO.FileNotFoundException] {
        return
    } catch {
        # opened by another process: there is a live gate
    }
    if ($env:DATACUBE_LOCK_HOLDER) {
        $alive = $false
        try { $null = [System.Diagnostics.Process]::GetProcessById([int]$env:DATACUBE_LOCK_HOLDER); $alive = $true } catch { }
        if ($alive) { return }
    }
    Fail "há um portão da F1 em andamento nesta pasta ($DatacubeHome): espere terminar. Ele recria a API e roda backup; se nenhum estiver rodando e esta mensagem continuar, apague $path."
}

# up and status warn when the test emitter of a gate that has not finished: the API may be accepting test tokens.
function Write-GateLeftoverWarning {
    # The backup that the gate itself calls (DATACUBE_LOCK_HOLDER) coexists with idp-teste on purpose and does not warn.
    if ($env:DATACUBE_LOCK_HOLDER) { return }
    $path = Join-Path $DatacubeHome '.gate.lock'
    try {
        $probe = New-Object System.IO.FileStream($path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        $probe.Dispose()
        [Console]::Error.WriteLine("datacube: AVISO: sobrou a trava de um portão da F1 que morreu no meio ($path): pode haver dados de teste na instalação. Rode: datacube gate f1 --clean")
    } catch [System.IO.FileNotFoundException] {
        # without locking
    } catch {
        # VIVO Gate (lock opened by another process): idp-teste is his (up and backup refuse for another reason, in Assert-NoGateRunning).
        return
    }
    $left = @(Invoke-Docker ps -aq --filter "label=com.docker.compose.project=$Project" --filter 'label=com.docker.compose.service=idp-teste') | Where-Object { $_ }
    if ($left) {
        [Console]::Error.WriteLine('datacube: AVISO: sobrou o emissor de teste (idp-teste) de um portão da F1 que não terminou: a API pode estar aceitando tokens de TESTE e há dados de teste na instalação. Rode: datacube gate f1 --clean')
    }
}

# Runs a command in the test container, connected to the networks of the installation <project>, with its secrets and Docker socket. The container is born on the internal
# network, also enters the storage network and is always removed. The output appears live; the code is from the command.
function Invoke-GateContainer([string]$ProjectName, [string]$SecretsDir, [string]$Api, [string[]]$Command) {
    $script:GateCounter++
    $name = "datacube-gate-$PID-$($script:GateCounter)"
    $createArgs = @(
        'create', '--name', $name, '--network', "${ProjectName}_internal", '--user', '0', '--memory', '1500m',
        '-v', "$($script:GateCode):/code", '-v', "$($script:GateState):/state", '-v', "$($script:GateShared):/shared", '-v', "$($script:GateVault):/vault",
        '-v', "${SecretsDir}:/secrets:ro", '-v', "${ProjectName}_storage_client:/storage-client:ro", '-v', "${ProjectName}_telemetry:/telemetry:ro",
        '-v', '/var/run/docker.sock:/var/run/docker.sock',
        '-w', '/code',
        '-e', "F1_API=$Api", '-e', 'F1_API_INTERNAL=http://api:8080', '-e', 'F1_SECRETS=/secrets', '-e', 'F1_STATE=/state', '-e', 'F1_SHARED=/shared', '-e', 'F1_VAULT=/vault',
        '-e', "F1_ROUND=$($script:GateRound)", '-e', "F1_PROJECT=$ProjectName", '-e', "F1_WORKER_VOLUME=$($script:GateWorker)",
        '-e', 'DATACUBE_POLARIS_ENDPOINT=http://polaris:8181', '-e', 'DATACUBE_POLARIS_CREDENTIAL_FILE=/storage-client/publisher.json',
        '-e', 'DATACUBE_STORAGE_ENDPOINT=http://seaweedfs:8333', '-e', 'DATACUBE_STORAGE_READER_ROLE_ARN=arn:aws:iam::000000000000:role/DatacubeReader',
        '-e', 'DATACUBE_PYDEPS=/opt/pydeps',
        $script:GateImage) + $Command
    $null = & docker @createArgs
    if ($LASTEXITCODE -ne 0) { return 125 }
    $null = & docker network connect "${ProjectName}_storage" $name
    if ($LASTEXITCODE -ne 0) { $null = & docker rm -f $name 2>$null; return 125 }
    # Out-Host: the output goes straight to the console and does not enter the returned value (the output code).
    & docker start -a $name | Out-Host
    $code = $LASTEXITCODE
    $null = & docker rm -f $name 2>$null
    return $code
}

function Invoke-GateRun([string[]]$Command) {
    return (Invoke-GateContainer $Project (Join-Path $DatacubeHome 'secrets') 'http://gateway:8080' $Command)
}

function Invoke-GateLite([string[]]$Rest2) {
    return (Invoke-GateRun (@('node', "tests/$($script:GatePhase)/lite/index.ts") + $Rest2))
}

# --- preparo -----------------------------------------------------------------------------------------------------------------------------

function Initialize-GateImage {
    $key = Get-GateImageKey
    # No double quotes in the argument: powershell.exe 5.1 does not escape them by calling native programs and the docker would receive the broken model.
    $labels = Invoke-Docker image inspect $script:GateImage --format '{{json .Config.Labels}}'
    $have = $null
    if ($script:DockerExit -eq 0) { try { $have = (("$labels" | ConvertFrom-Json).'datacube.gate-key') } catch { $have = $null } }
    if ($script:DockerExit -eq 0 -and "$have".Trim() -eq $key) {
        Say 'Imagem de teste do portão já pronta.'
        return
    }
    $tree = Get-GateDuckdbTree
    if (-not $tree) { Fail "não achei a árvore de bibliotecas do DuckDB em $($script:GateDuckdbDir)\adapter.json (campo runtime.libs.treeDigest)." }
    Say 'Construindo a imagem de teste do portão (na primeira vez baixa as bibliotecas Python do lock e leva alguns minutos)...'
    # Dockerfile copies the DuckDB lock and installer from the NOMEADO dockdb context (without which Docker would search for the docker.io/library/duckdb image). No double quotes within arguments.
    $duckdbContext = 'duckdb=' + (Join-Path $RepoDir $script:GateDuckdbDir)
    $duckdbTree = 'DUCKDB_TREE=' + $tree
    $null = & docker build -q --label "datacube.gate-key=$key" -f (Join-Path $DistDir 'ci\armazenamento\Dockerfile') --build-context $duckdbContext --build-arg $duckdbTree -t $script:GateImage (Join-Path $RepoDir 'adapters\engines\iceberg-publisher')
    if ($LASTEXITCODE -ne 0) { Fail 'não consegui construir a imagem de teste do portão (veja a mensagem acima; é preciso internet na primeira vez).' }
}

# The sandbox runtime image (Python, fixed by the digest) needs to be in the Docker before the suite runs: the gate dispatcher asks Docker to create her container and
# does not download anything (the restricted proxy only lets you create, start and remove).
function Initialize-GateRuntime {
    $image = Get-GateRuntimeImage
    if (-not $image) { Fail "não achei a imagem do runtime Python em $($script:GateRuntimeAdapter) (campo runtime.image, fixado por digest)." }
    $null = Invoke-Docker image inspect $image
    if ($script:DockerExit -eq 0) {
        Say 'Imagem do runtime Python do sandbox já presente.'
        return
    }
    Say 'Baixando a imagem do runtime Python do sandbox (fixada pelo digest; só na primeira vez)...'
    $null = & docker pull --platform linux/amd64 $image
    if ($LASTEXITCODE -ne 0) { Fail "não consegui baixar a imagem do runtime Python ($image). É preciso internet na primeira vez." }
}

function Initialize-GateVolumes {
    foreach ($volume in $script:GateCode, $script:GateState, $script:GateShared, $script:GateVault, $script:GateWorker) {
        $null = & docker volume create $volume
        if ($LASTEXITCODE -ne 0) { Fail "não consegui criar o volume $volume." }
    }
}

# Copy the tree code to the test volume (the test container does not mount the repository) and install the Node dependencies when the lock changed.
function Copy-GateCode {
    Say 'Copiando o código do portão para o volume de teste...'
    $copy = @'
set -eu
cd /code
rm -rf tests workers adapters contracts evals
mkdir -p platform
find platform -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} +
cd /src
tar cf - --exclude=node_modules --exclude=.git platform workers adapters contracts tests evals | tar xf - -C /code
'@
    $null = & docker run --rm --user 0 -v "${RepoDir}:/src:ro" -v "$($script:GateCode):/code" $script:GateImage sh -c $copy
    if ($LASTEXITCODE -ne 0) { Fail 'não consegui copiar o código para o volume de teste.' }
    $lock = (Get-GateFileSha256 (Join-Path $RepoDir 'platform\package-lock.json')).Substring(0, 16)
    Say 'Conferindo as dependências do Node (na primeira vez baixa os pacotes e leva um ou dois minutos)...'
    $install = @'
set -eu
if grep -qx -- $1 node_modules/.f1-lock 2>/dev/null; then exit 0; fi
npm ci --ignore-scripts --no-audit --no-fund > /dev/null
echo $1 > node_modules/.f1-lock
'@
    $null = & docker run --rm --user 0 -v "$($script:GateCode):/code" -w /code/platform (Get-GateNodeRef) sh -c $install sh $lock
    if ($LASTEXITCODE -ne 0) { Fail 'não consegui instalar as dependências do portão (é preciso internet na primeira vez).' }
    $worker = @'
set -eu
rm -rf /w/* /w/.[!.]* 2>/dev/null || true
cp -r /code/workers/python/. /w/
chmod -R a+rX /w
'@
    $null = & docker run --rm --user 0 -v "$($script:GateCode):/code:ro" -v "$($script:GateWorker):/w" $script:GateImage sh -c $worker
    if ($LASTEXITCODE -ne 0) { Fail 'não consegui preparar o volume do worker.' }
}

# --- test identity in API ------------------------------------------------------------------------------------------------------------------------------------------

function Wait-GateApi {
    for ($i = 0; $i -lt 45; $i++) {
        if (Test-ApiReady) { return }
        Start-Sleep -Seconds 2
    }
    Invoke-Compose logs --tail 40 api
    Fail 'a API não ficou pronta em 90 segundos.'
}

function Set-GateComposeEnvironment {
    $env:DATACUBE_GATE_SHARED_VOLUME = $script:GateShared
    $env:DATACUBE_GATE_VAULT_VOLUME = $script:GateVault
    Set-DatacubeEnvironment
    $id = Invoke-Docker image inspect datacube-api:local --format '{{.Id}}'
    $env:DATACUBE_API_IMAGE_ID = if ($script:DockerExit -eq 0 -and $id) { ([string]($id | Select-Object -First 1)).Trim() } else { '' }
}

# The installation gateway only accepts Host 127.0.0.1:<port> (DAT-55). The gate suite runs DENTRO from the network and calls http://gateway:8080: during the gate (and only in it)
# gateway-origin.conf wins an extra rule for this Host. The original is saved next door (gateway-origin.conf.gate-orig) and returns at the end, including in failure and --clean.
function Set-GateGatewayOrigin {
    $file = Join-Path $DatacubeHome 'gateway-origin.conf'
    $orig = "$file.gate-orig"
    if (-not (Test-Path -LiteralPath $file) -and -not (Test-Path -LiteralPath $orig)) { return }
    if (-not (Test-Path -LiteralPath $orig)) { Copy-Item -LiteralPath $file -Destination $orig -Force }
    $text = [System.IO.File]::ReadAllText($orig)
    if (-not $text.Contains('default 0;')) { Fail 'o gateway-origin.conf tem um formato inesperado; não consigo liberar o Host do portão.' }
    Write-TextFile $file ($text.Replace('default 0;', 'default 0; ~^gateway:8080\| 1;'))
}

function Restore-GateGatewayOrigin {
    $file = Join-Path $DatacubeHome 'gateway-origin.conf'
    $orig = "$file.gate-orig"
    if (-not (Test-Path -LiteralPath $orig)) { return }
    Copy-Item -LiteralPath $orig -Destination $file -Force
    Remove-Item -LiteralPath $orig -Force
}

function Connect-GateIdp {
    Say 'Ligando a API ao emissor de teste (a API é recriada agora e volta ao normal no fim)...'
    Set-GateComposeEnvironment
    $script:GateAttached = $true
    Set-GateGatewayOrigin
    $env:DATACUBE_COMPOSE_EXTRA = Join-Path $DistDir "compose/gate/$($script:GatePhase).yaml"
    $upArgs = @('up', '-d', '--wait', '--wait-timeout', '180', 'idp-teste') + $script:GateExtraServices + @('api')
    Invoke-Compose @upArgs
    if ($script:ComposeExit -ne 0) { Fail 'a API não subiu com o emissor de teste (veja "datacube logs api").' }
    Wait-GateApi
    # The file changed: Compose recreates the gateway (configs change the hash of the service).
    Invoke-Compose up -d --wait --wait-timeout 120 --force-recreate --no-deps gateway
    if ($script:ComposeExit -ne 0) { Fail 'o gateway não subiu com o Host do portão (veja "datacube logs gateway").' }
}

function Disconnect-GateIdp {
    if (-not $script:GateAttached) { return $true }
    Say 'Devolvendo a API à configuração normal...'
    Set-GateComposeEnvironment
    $env:DATACUBE_COMPOSE_EXTRA = Join-Path $DistDir "compose/gate/$($script:GatePhase).yaml"
    $rmArgs = @('rm', '-sf', 'idp-teste') + $script:GateExtraServices
    $null = Invoke-ComposeQuiet @rmArgs
    Remove-Item Env:\DATACUBE_COMPOSE_EXTRA -ErrorAction SilentlyContinue
    $script:GateAttached = $false
    Restore-GateGatewayOrigin
    Invoke-Compose up -d --wait --wait-timeout 120 --force-recreate --no-deps gateway | Out-Host
    if ($script:ComposeExit -eq 0) { Invoke-Compose up -d --wait --wait-timeout 180 api | Out-Host }
    if ($script:ComposeExit -ne 0) {
        [Console]::Error.WriteLine('datacube: ATENÇÃO: a API NÃO voltou sozinha à configuração normal. Rode "datacube up".')
        return $false
    }
    Wait-GateApi
    return $true
}

# ---cleaning ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

function Clear-GateData {
    if ((Invoke-GateLite @('cleanup')) -eq 0) { $script:GateDirty = $false; return $true }
    [Console]::Error.WriteLine("datacube: ATENÇÃO: não consegui apagar todos os dados de teste. Rode `"datacube gate $($script:GatePhase) --clean`".")
    return $false
}

function Remove-GateVolumes {
    foreach ($volume in $script:GateState, $script:GateShared, $script:GateVault, $script:GateWorker, $script:GateLedger) {
        $null = & docker volume rm -f $volume 2>$null
    }
}

# Deletes what a Compose project has (containers, networks and volumes), finding everything by the Compose label. Only accepts the restored gate project, and only if the
# gate left the marker that it was it who created it (step c): a project of the same name that the user has on his own is not touched.
function Remove-GateProjectByLabel([string]$ProjectName) {
    if ($ProjectName -ne $script:GateRestored -or $ProjectName -eq $Project) { return }
    $marker = Join-Path $script:GateDir 'restaurada.marcador'
    if (-not (Test-Path -LiteralPath $marker)) {
        $existing = @(@(Invoke-Docker ps -aq --filter "label=com.docker.compose.project=$ProjectName") | Where-Object { $_ })
        if ($existing.Count -gt 0) { [Console]::Error.WriteLine("datacube: aviso: existe o projeto $ProjectName, mas o portão não o criou (sem o marcador $marker): não toquei nele.") }
        return
    }
    $ids = @(@(Invoke-Docker ps -aq --filter "label=com.docker.compose.project=$ProjectName") | Where-Object { $_ })
    if ($ids.Count -gt 0) { $null = & docker rm -f @ids 2>$null }
    $nets = @(@(Invoke-Docker network ls -q --filter "label=com.docker.compose.project=$ProjectName") | Where-Object { $_ })
    if ($nets.Count -gt 0) { $null = & docker network rm @nets 2>$null }
    $vols = @(@(Invoke-Docker volume ls -q --filter "label=com.docker.compose.project=$ProjectName") | Where-Object { $_ })
    if ($vols.Count -gt 0) { $null = & docker volume rm -f @vols 2>$null }
    $null = & docker volume rm -f "${ProjectName}_ledger" 2>$null
    Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue
}

# What the step (c) leaves on disk and Docker: copy of the data and SEGREDOS of the installation, the exported ledger and the restored installation. Wheel at the end of every round
# (including interrupted) and --clean. The logs (log\) are only left if something has failed, for anyone who will investigate.
function Remove-GateLeftovers([bool]$IncludingLog) {
    $names = @('backups', 'chaves', 'restore', 'guardado')
    if ($IncludingLog) { $names += 'log' }
    foreach ($name in $names) {
        $dir = Join-Path $script:GateDir $name
        if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue }
    }
    Remove-GateProjectByLabel $script:GateRestored
}

# During cleaning Ctrl+C becomes a common key (does not cut the wipe). No console (tests, redirected input) the property does not exist and nothing changes.
function Disable-GateInterrupt {
    try { [Console]::TreatControlCAsInput = $true } catch { }
}

# --- backup e restore (DAT-35) -----------------------------------------------------------------------------------------------------------

# The backup and the restorare live in backup.ps1 and restore.ps1 (DAT-35). Without them the step (c) is PULADO (and the result of the gate is PARCIAL).
function Test-GateBackupInstalled {
    $dir = Split-Path -Parent $script:GateCli
    return ((Test-Path -LiteralPath (Join-Path $dir 'backup.ps1')) -and (Test-Path -LiteralPath (Join-Path $dir 'restore.ps1')))
}

# Call CLI again as a separate program (an "Fail" of it does not break down the gate), showing the live output and guardando-a in <file>. Return the code.
# Always pass the gate ledger or the restored ledger during purge. Never use the installation ledger.
function Invoke-GateCli([string]$Out, [string[]]$CliArgs, [hashtable]$EnvOverride = @{}) {
    if (-not $script:GateCliLedger -or $script:GateCliLedger -eq $script:GateInstallLedger) {
        Fail "erro interno do portão: o volume de ledger da chamada ($($script:GateCliLedger)) é vazio ou é o da instalação."
    }
    $overrides = @{ DATACUBE_LEDGER_VOLUME = $script:GateCliLedger; DATACUBE_LEDGER_SOURCE_VOLUME = $null; DATACUBE_LOCK_HOLDER = [string]$PID }
    foreach ($key in $EnvOverride.Keys) { $overrides[$key] = $EnvOverride[$key] }
    $saved = @{}
    foreach ($key in $overrides.Keys) {
        $saved[$key] = [Environment]::GetEnvironmentVariable($key)
        [Environment]::SetEnvironmentVariable($key, $overrides[$key])
    }
    try {
        $lines = New-Object System.Collections.Generic.List[string]
        & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $script:GateCli @CliArgs 2>&1 | ForEach-Object { $text = "$_"; Write-Host $text; $lines.Add($text) }
        $code = $LASTEXITCODE
        [System.IO.File]::WriteAllLines($Out, $lines.ToArray(), $Utf8NoBom)
        return $code
    } finally {
        foreach ($key in $overrides.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
    }
}

function Skip-GateStepC([string]$Reason) {
    $script:GateSkippedC = $Reason
    if ((Invoke-GateLite @('c-pular', $Reason)) -ne 0) { $script:GateFailed = $true }
}

function Invoke-GateStepC {
    if ($script:GateSkipC) { Skip-GateStepC 'pulado a pedido (--skip-c)'; return }
    if (-not (Test-GateBackupInstalled)) { Skip-GateStepC 'pulado: backup ainda não instalado'; return }
    Say ''
    Say 'Passo (c): backup, excluir, alterar e restaurar em projeto isolado'
    $restoreProject = $script:GateRestored
    $restorePort = if ($env:DATACUBE_GATE_PORT) { [int]$env:DATACUBE_GATE_PORT } else { $Port + 1 }
    $restoreHome = Join-Path $script:GateDir 'restore'
    $backups = Join-Path $script:GateDir 'backups'
    $keys = Join-Path $script:GateDir 'chaves'
    $savedDir = Join-Path $script:GateDir 'guardado'
    $log = Join-Path $script:GateDir 'log'
    foreach ($dir in $backups, $keys, $restoreHome, $savedDir) { if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force } }
    New-Item -ItemType Directory -Force -Path $script:GateDir, $log | Out-Null
    # The <project>-gate project will be created by this gate from here: the marker authorizes --clean to erase it if the gate dies in the middle.
    [System.IO.File]::WriteAllText((Join-Path $script:GateDir 'restaurada.marcador'), $script:GateRound, $Utf8NoBom)
    # Ledger of the ever new gate: the exported file only grows and is compared to the database, and that of a previous round is not prefixed from this one.
    $null = & docker volume rm -f $script:GateLedger 2>$null
    $script:GateCliLedger = $script:GateLedger
    if ((Invoke-GateLite @('c-semear')) -ne 0) { $script:GateFailed = $true }
    # The backup restarts the services at the end; with the add-on connected in the child process environment, the API returns with the test emitter (the gate still needs it).
    if ((Invoke-GateCli (Join-Path $log 'backup.txt') @('backup', '--dir', $backups, '--keys-dir', $keys)) -eq 0) {
        $null = Invoke-GateLite @('c-fato', 'o backup terminou (pacote de dados e arquivo de chaves em pastas separadas)', 'ok')
        if ((Invoke-GateLite @('c-depois')) -ne 0) { $script:GateFailed = $true }
        # The delete ledger goes to a file outside of Docker and the package (README backup, step 3): it is the copy that is guarded next to the keys.
        New-Item -ItemType Directory -Force -Path $savedDir | Out-Null
        $ledgerFile = Join-Path $savedDir 'ledger.ndjson'
        $ledgerOut = Join-Path $log 'ledger-export.txt'
        if (((Invoke-GateCli $ledgerOut @('ledger-export', '--out', $ledgerFile)) -eq 0) -and (Test-Path -LiteralPath $ledgerFile) -and ((Get-Item -LiteralPath $ledgerFile).Length -gt 0) -and (Test-Path -LiteralPath "$ledgerFile.meta.json")) {
            $null = Invoke-GateLite @('c-fato', 'o ledger de exclusão foi guardado em arquivo, fora do Docker e do pacote (datacube ledger-export --out)', 'ok')
        } else {
            $script:GateFailed = $true
            $null = Invoke-GateLite @('c-fato', 'o ledger de exclusão foi guardado em arquivo (datacube ledger-export --out)', 'falhou', "veja $ledgerOut")
        }
        $backupId = @(Get-ChildItem -LiteralPath $backups -Directory | Sort-Object Name | Select-Object -Last 1 | ForEach-Object { $_.Name })[0]
        $restoreOut = Join-Path $log 'restore.txt'
        # The restored one does not take the complement of the gate: it is only checked from the inside (database and storage of it).
        $restoreArgs = @('restore', (Join-Path $backups $backupId), '--keys', (Join-Path $keys "$backupId.keys.tar"), '--project', $restoreProject, '--port', [string]$restorePort, '--home', $restoreHome)
        if ($script:GateForce) { $restoreArgs += '--force' }
        $restoreCode = Invoke-GateCli $restoreOut $restoreArgs @{ DATACUBE_COMPOSE_EXTRA = $null }
        if ($restoreCode -eq 0 -and (Test-GateFileContains $restoreOut 'Restauração CONCLUÍDA')) {
            $null = Invoke-GateLite @('c-fato', 'o restore terminou com o tráfego aberto (Restauração CONCLUÍDA), num projeto isolado', 'ok')
            Write-GateRestoreFacts $restoreOut
            if ((Invoke-GateContainer $restoreProject (Join-Path $restoreHome 'secrets') 'http://api:8080' @('node', "tests/$($script:GatePhase)/lite/index.ts", 'c-verificar')) -ne 0) { $script:GateFailed = $true }
        } else {
            $script:GateFailed = $true
            $null = Invoke-GateLite @('c-fato', 'o restore terminou com o tráfego aberto', 'falhou', "veja $restoreOut")
        }
        Remove-GateRestored $restoreProject $restoreHome
    } else {
        $script:GateFailed = $true
        $null = Invoke-GateLite @('c-fato', 'o backup terminou', 'falhou', "veja $(Join-Path $log 'backup.txt')")
    }
    if ((Invoke-GateLite @('c-fechar')) -ne 0) { $script:GateFailed = $true }
    # Copy of the data and real secrets: does not stay on disk. The gate ledger (volume) also comes out. Whatever the restored purge has left leaves by label (and the marker with it).
    foreach ($dir in $backups, $keys, $restoreHome, $savedDir) { if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue } }
    Remove-GateProjectByLabel $script:GateRestored
    $null = & docker volume rm -f $script:GateLedger 2>$null
}

# What the output of the rest proves about the ledger and the order of traffic (the rest is checked inside, in the c-verificar phase).
function Write-GateRestoreFacts([string]$Out) {
    if (Test-GateFileContains $Out 'exportando o ledger de exclusão da instalação de origem') {
        $null = Invoke-GateLite @('c-fato', 'o restore exportou sozinho o ledger da instalação de origem antes de tudo (a exclusão feita depois do backup também não volta)', 'ok')
    } else {
        $script:GateFailed = $true
        $null = Invoke-GateLite @('c-fato', 'o restore exportou sozinho o ledger da instalação de origem antes de tudo', 'falhou', "a saída do restore não mostra a exportação (veja $Out)")
    }
    $closed = Get-GateFileLine $Out 'a API responde 503 enquanto o portão estiver fechado'
    $opened = Get-GateFileLine $Out 'Restauração CONCLUÍDA'
    if ($closed -gt 0 -and $opened -gt 0 -and $closed -lt $opened) {
        $null = Invoke-GateLite @('c-fato', 'o tráfego nasceu fechado (a API respondia 503) e só abriu no fim, depois de reaplicar o ledger e reconciliar', 'ok')
    } else {
        $script:GateFailed = $true
        $null = Invoke-GateLite @('c-fato', 'o tráfego nasceu fechado e só abriu no fim', 'falhou', "a ordem não aparece na saída do restore (veja $Out)")
    }
}

function Remove-GateRestored([string]$RestoreProject, [string]$RestoreHome) {
    # The ledger that the purge maintains is RESTAURADA (<project>-gate_ledger), never the one of the installation.
    $script:GateCliLedger = "${RestoreProject}_ledger"
    $null = Invoke-GateCli (Join-Path $script:GateDir 'log\purge.txt') @('purge', '--yes') @{ DATACUBE_PROJECT = $RestoreProject; DATACUBE_HOME = $RestoreHome; DATACUBE_COMPOSE_EXTRA = $null }
    $null = & docker volume rm -f "${RestoreProject}_ledger" 2>$null
    $script:GateCliLedger = $script:GateLedger
}

# ---guitars ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

function Copy-GateReport {
    if (-not $script:GateReport) { $script:GateReport = Join-Path $script:GateDir 'relatorio' }
    New-Item -ItemType Directory -Force -Path $script:GateReport | Out-Null
    # Only what was copied gets open permission (so that the machine owner can delete what the container, which runs as root, created): the folder requested may be of general use.
    $copy = @'
mkdir -p /out/lite
cp -r /state/lite/. /out/lite/ 2>/dev/null || true
cp /state/suite.json /out/suite.json 2>/dev/null || true
cp /state/f2-world.json /out/f2-world.json 2>/dev/null || true
chmod -R a+rwX /out/lite 2>/dev/null || true
chmod a+rw /out/suite.json 2>/dev/null || true
'@
    $null = & docker run --rm --user 0 -v "$($script:GateState):/state:ro" -v "$($script:GateReport):/out" $script:GateImage sh -c $copy 2>$null
    Say "Relatórios (JSON) em $($script:GateReport)"
}

function Invoke-GateSuite {
    Say ''
    Say "Suíte de aceite (tests/$($script:GatePhase)): um arquivo por critério, contra a instalação real."
    if ($script:GatePhase -eq 'f2') { $cmd = 'node --test --test-concurrency=1 --test-reporter=spec --test-reporter-destination=stdout --test-reporter=./tests/f2/reporter.mjs --test-reporter-destination=/state/suite.json tests/f2/fluxo-*.test.ts tests/f2/sec-*.test.ts' }
    else { $cmd = 'node --test --test-concurrency=1 --test-reporter=spec --test-reporter-destination=stdout --test-reporter=./tests/f1/reporter.mjs --test-reporter-destination=/state/suite.json tests/f1/sec-*.test.ts' }
    if ((Invoke-GateRun @('sh', '-c', $cmd)) -ne 0) { $script:GateFailed = $true }
}

function Invoke-GateLiteScript {
    Say ''
    Say 'Roteiro lite: três passos contra a instalação em uso.'
    if ((Invoke-GateLite @('a')) -ne 0) { $script:GateFailed = $true }
    if ((Invoke-GateLite @('b')) -ne 0) { $script:GateFailed = $true }
    Invoke-GateStepC
}

function Invoke-Gate {
    if ($Rest.Count -lt 1 -or @('f1', 'f2') -notcontains $Rest[0]) { Show-GateUsage; exit 64 }
    $script:GatePhase = $Rest[0]
    $script:GatePhaseUp = $Rest[0].ToUpper()
    $script:GateExtraServices = @()
    if ($script:GatePhase -eq 'f2') { $script:GateExtraServices = @('modelo-sintetico') }
    $wantLite = $false; $wantSuite = $false; $cleanOnly = $false
    $i = 1
    while ($i -lt $Rest.Count) {
        switch ($Rest[$i]) {
            '--lite' { $wantLite = $true }
            '--suite' { $wantSuite = $true }
            '--keep' { $script:GateKeep = $true }
            '--skip-c' { $script:GateSkipC = $true }
            '--force' { $script:GateForce = $true }
            '--clean' { $cleanOnly = $true }
            '--report-dir' {
                if ($i + 1 -ge $Rest.Count) { Fail '--report-dir precisa de um valor' }
                $i++
                $script:GateReport = $Rest[$i]
            }
            default { Fail "opção desconhecida para gate $($script:GatePhase): $($Rest[$i])" }
        }
        $i++
    }
    if (-not $cleanOnly -and -not $wantLite -and -not $wantSuite) { Show-GateUsage; exit 64 }
    # powershell.exe 5.1 inherits the PSModulePath from whom it was called; coming from a pwsh 7 he first finds the modules of 7 and does not load them (datacube.cmd already cleans it;
    # called directly by .ps1, we clean here). Nothing here depends on module, but the child processes inherit this environment.
    $env:PSModulePath = ''
    # The report folder is now absolute: the container that copies the reports sets the path as it is.
    if ($script:GateReport -and -not [System.IO.Path]::IsPathRooted($script:GateReport)) {
        $script:GateReport = [System.IO.Path]::GetFullPath((Join-Path (Get-Location).ProviderPath $script:GateReport))
    }
    if (-not ((Test-Path -LiteralPath (Join-Path $DatacubeHome 'installation.json')) -and (Test-Path -LiteralPath (Join-Path $DatacubeHome 'secrets\pg_superuser_password')))) {
        Fail "não há instalação em $DatacubeHome (rode `"up`" antes)"
    }
    $null = Invoke-Docker info
    if ($script:DockerExit -ne 0) { Fail 'o Docker não responde. Abra o Docker Desktop (ou inicie o serviço do Docker) e rode de novo.' }
    $script:GateRound = (New-RandomHex).Substring(0, 6)
    $script:GateDir = Join-Path $DatacubeHome "gate-$($script:GatePhase)"
    $script:GateCli = if ($env:DATACUBE_GATE_CLI) { $env:DATACUBE_GATE_CLI } else { Join-Path $ScriptDir 'datacube.ps1' }
    $script:GateRestored = "$Project-gate"
    # With a stuntman in place of CLI (tests), backup and restor were NOT the real ones: the result is not worth as evidence.
    $script:GateDouble = ((Get-GateFullPath $script:GateCli) -ine (Get-GateFullPath (Join-Path $ScriptDir 'datacube.ps1')))
    $script:GateInstallLedger = if ($env:DATACUBE_LEDGER_VOLUME) { $env:DATACUBE_LEDGER_VOLUME } else { "${Project}_ledger" }
    $script:GateCliLedger = $script:GateLedger
    Get-GateSource
    $ram = Get-Fact 'host_available_mib'
    if ((Test-Number $ram) -and [int]$ram -lt 2048) {
        Say "Aviso: RAM disponível $(Format-Gib ([double]$ram)) GiB. O portão usa até 1,5 GiB a mais no contêiner de teste e, no passo (c), sobe uma segunda instalação; com pouca memória feche programas pesados ou use --skip-c."
    }
    # The lock comes before the try: if another gate is running, this exits without cleaning anything (cleaning is of the other).
    Enter-GateLock
    $exitCode = 0
    try {
        if ($cleanOnly) {
            Initialize-GateImage
            Initialize-GateVolumes
            Copy-GateCode
            # A gate that died in the middle may have left the API with the test emitter: if idp-teste exists, the API returns to normal first; only then the data comes out.
            $left = Invoke-Docker ps -aq --filter "label=com.docker.compose.project=$Project" --filter 'label=com.docker.compose.service=idp-teste'
            if ($left) { $script:GateAttached = $true }
            if (Test-Path -LiteralPath (Join-Path $DatacubeHome 'gateway-origin.conf.gate-orig')) { $script:GateAttached = $true }
            if (-not (Disconnect-GateIdp)) { $exitCode = 1 }
            $null = Clear-GateData
            Remove-GateLeftovers $true
            Say 'Pronto: nada de teste ficou na instalação.'
        } else {
            if (-not (Test-ApiReady)) { Fail 'a instalação não está pronta (rode "datacube up" e espere terminar).' }
            Say "Portão $($script:GatePhaseUp) (rodada $($script:GateRound), commit $($script:GateSha), $($script:GateTree)) contra $Project em http://127.0.0.1:$Port"
            Initialize-GateImage
            Initialize-GateRuntime
            Initialize-GateVolumes
            Copy-GateCode
            if ((Invoke-GateLite @('prepare')) -ne 0) { Fail 'não consegui gerar as chaves de teste.' }
            Connect-GateIdp
            Say 'Semeando o mundo de teste (tenants A e B, pessoas, regras e datasets com snapshots reais)...'
            $script:GateDirty = $true
            if ((Invoke-GateLite @('seed')) -ne 0) { Fail 'não consegui semear o mundo de teste.' }
            if ($wantSuite) { Invoke-GateSuite }
            if ($wantLite) { Invoke-GateLiteScript }
            Copy-GateReport
            Say ''
            if ($script:GateFailed) {
                Say "Resultado do portão $($script:GatePhaseUp): NÃO PASSOU. Veja acima o que falhou (FALHOU) e os relatórios em $($script:GateReport). (commit $($script:GateSha), $($script:GateTree))"
                $exitCode = 1
            } elseif ($script:GateSkippedC) {
                Say "Resultado do portão $($script:GatePhaseUp): PARCIAL (backup não testado: o passo (c) $($script:GateSkippedC)). Não vale como aceite: rode de novo com o backup instalado e sem --skip-c. (commit $($script:GateSha), $($script:GateTree))"
                $exitCode = 3
            } else {
                if ($script:GateDouble) {
                    Say "Resultado do portão $($script:GatePhaseUp): PASSOU (dublê de backup e restore em uso: NÃO vale como evidência). (commit $($script:GateSha), $($script:GateTree))"
                } else {
                    Say "Resultado do portão $($script:GatePhaseUp): PASSOU. (commit $($script:GateSha), $($script:GateTree))"
                }
            }
        }
        $script:GateCompleted = $true
    } finally {
        Disable-GateInterrupt
        # 1) The API returns to normal before anything else: it is the one that closes the window in which it accepts the test emitter.
        if (-not (Disconnect-GateIdp)) { $exitCode = 1 }
        if (-not $script:GateKeep) {
            # 2) The test data.
            if ($script:GateDirty) {
                Say ''
                Say 'Apagando o que o portão criou...'
                if (-not (Clear-GateData)) { $exitCode = 1 }
            }
            # 3) Data copies and step secrets (c), restored installation and volumes. Records stay if the round has not passed clean.
            Remove-GateLeftovers ($script:GateCompleted -and $exitCode -eq 0 -and -not $script:GateFailed)
            Remove-GateVolumes
        }
        Exit-GateLock
    }
    exit $exitCode
}
