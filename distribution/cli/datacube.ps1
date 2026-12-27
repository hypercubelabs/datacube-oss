# datacube: compact installation of Datacube with a command (Windows, PowerShell 5.1 or newer).
# Call datacube.cmd:
#
#   datacube doctor checks RAM, Docker VM memory, disk, port and Compose. datacube up [--force] runs the
#   checks, prepares secrets, images and services, applies migrations and configures the Iceberg catalog. prints
#   the datacube down URL for and removes containers; the data (volumes) stay
#   datacube dev on.off.status mode dev: the code of this checkout is linked to containers (without mounting image with
#   each change) datacube status, health and memory of datacube
#   gate f1 --lite F1 gate services: script of about 15 minutes against this installation (or --suite: the full suite)
#   datacube logs [-f] [name] service records datacube
#   purge --yes deletes everything: containers, data volumes and secrets (the volume of the exclusion ledger
#   datacube backup pauses writes, verifies a cold copy and stores the keys separately.
#   datacube restare <backup> restores in an isolated project, with closed traffic until the ledger reapplys and reconcile
#   datacube ledger-export [--out ARQUIVO] exports the exclusion ledger to the volume outside of backup; --out also guard a copy outside of Docker
#
# No require Node. The only doctor SUGERE settings (e.g. [wsl2] memory=7GB); this program never changes
# user files or settings, from Docker or WSL. Mirror distribution/cli/datacube.sh (same rules and texts).
#
# Backup and restoration live in backup.ps1 and restore.ps1 (this file reads them). Backup variables: DATACUBE_BACKUP_DIR (default <home>\backups, data
# package) and DATACUBE_BACKUP_CHAVES_DIR (default <home>\backup-keys, key file: SEPARADA folder, preferably outside this machine).
#
# Optional variables: DATACUBE_HOME (default <repo>\.datacube), DATACUBE_PROJECT (datacube standard),
# DATACUBE_PORT (standard 8470; 127.0.0.1 only), DATACUBE_READY_TIMEOUT ( API waiting seconds; standard 90). DATACUBE_DOCTOR_FACTS points to a file name=value that
# DATACUBE_STS_TOKEN_DURATION and DATACUBE_STS_MAX_SESSION (standard 15m and 1h) fix the life of
# temporary credentials of storage in the creation of secrets (tests).
#
# External sources (databases and Object storage, opt-in): create $DATACUBE_HOME\fontes-externas.env with, for example, DATACUBE_DATABASE_DESTINATIONS=[]
# and DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE=true (one per line, no secrets). As long as the file exists, all up/down/status/backup uses the override
# connectors/database/compose.yaml; the gateway key and socket volume are created by themselves. Delete the file shuts down the module.
param(
    [Parameter(Position = 0)][string]$Command = 'help',
    [Parameter(Position = 1, ValueFromRemainingArguments = $true)][string[]]$Rest = @(),
    # ledger-export --out ARQUIVO: without this parameter, "--out" would marry (ambiguous) with -OutVariable and -OutBuffer of PowerShell and the script would not even start.
    [string]$Out = ''
)

# Native program output codes are checked by hand ($LASTEXITCODE); errors do not finish the script alone.
$ErrorActionPreference = 'Continue'
Set-StrictMode -Version 2.0

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DistDir = Split-Path -Parent $ScriptDir
$RepoDir = Split-Path -Parent $DistDir
$ComposeFile = Join-Path $DistDir 'compose\compact.yaml'
$ProfileFile = Join-Path $DistDir 'profiles\compact.json'
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $Utf8NoBom

$DatacubeHome = if ($env:DATACUBE_HOME) { $env:DATACUBE_HOME } else { Join-Path $RepoDir '.datacube' }
$Project = if ($env:DATACUBE_PROJECT) { $env:DATACUBE_PROJECT } else { 'datacube' }

function Say([string]$Text) { Write-Host $Text }
function Fail([string]$Text) { [Console]::Error.WriteLine("datacube: $Text"); exit 1 }

# F1 Gate (DAT-37): Only defines functions; they use what this file defines below when they are called.
# Installation package (release.json): images ready instead of build.
. (Join-Path $ScriptDir 'release.ps1')

# F1 Gate (continue):
. (Join-Path $ScriptDir 'gate.ps1')

# --------------------------------------------------------------------------------------------------------------
# Profile (doctor's limits): read from profiles\compact.json, the same source as the budget test.
# --------------------------------------------------------------------------------------------------------------
$Profile = Get-Content -Raw -Encoding UTF8 -LiteralPath $ProfileFile | ConvertFrom-Json
$ReqVmMib = [int]$Profile.requirements.vmMemoryMiB
$ReqRamMib = [int]$Profile.requirements.hostAvailableRamMiB
$ComfortRamMib = [int]$Profile.requirements.comfortRamMiB
$ReqDiskGib = [int]$Profile.requirements.diskFreeGiB
$ReqCompose = [string]$Profile.requirements.composeMin
$Port = [int]$Profile.requirements.port
# The project port and name come from the user environment and enter commands: only simple forms are accepted.
if ($env:DATACUBE_PORT) {
    if ($env:DATACUBE_PORT -notmatch '^[0-9]{1,5}$' -or [int]$env:DATACUBE_PORT -lt 1024 -or [int]$env:DATACUBE_PORT -gt 65535) { Fail 'DATACUBE_PORT inválida: use só um número de 1024 a 65535.' }
    $Port = [int]$env:DATACUBE_PORT
}
if ($Project.Length -gt 55) { Fail 'DATACUBE_PROJECT inválido: máximo de 55 caracteres (identidade estável do worker).' }
if ($Project -notmatch '^[a-z0-9][a-z0-9_-]*$') { Fail 'DATACUBE_PROJECT inválido: use letras minúsculas, dígitos, - e _ (começando por letra ou dígito).' }

# --------------------------------------------------------------------------------------------------------------
# The browser opens Datacube (equal to datacube.sh). Default: http://127.0.0.1:<porta>, only on this computer.
# To open by another address (home network, Tailscale), create $DATACUBE_HOME\endereco.env with DATACUBE_PUBLIC_URL=http://nome:porta
# and, if you want, DATACUBE_BIND=<IPv4> (standard 0.0.0.0 with own address, 127.0.0.1 without); then run up. Delete file back to default.
# The same variables in the environment are valid for an execution and win the file.
# --------------------------------------------------------------------------------------------------------------
$PublicUrl = [string]$env:DATACUBE_PUBLIC_URL
$BindAddress = [string]$env:DATACUBE_BIND
$addressFile = Join-Path $DatacubeHome 'endereco.env'
if (Test-Path -LiteralPath $addressFile -PathType Leaf) {
    foreach ($line in (Get-Content -Encoding UTF8 -LiteralPath $addressFile)) {
        $line = $line.Trim([char]0xFEFF).TrimEnd("`r")
        if ($line -eq '' -or $line.StartsWith('#')) { continue }
        if ($line.StartsWith('DATACUBE_PUBLIC_URL=')) { if (-not $PublicUrl) { $PublicUrl = $line.Substring(20) } }
        elseif ($line.StartsWith('DATACUBE_BIND=')) { if (-not $BindAddress) { $BindAddress = $line.Substring(14) } }
        else { Fail 'endereco.env: linha inválida ou variável não permitida (só DATACUBE_PUBLIC_URL e DATACUBE_BIND).' }
    }
}
if (-not $PublicUrl) { $PublicUrl = "http://127.0.0.1:$Port" }
$PublicUrl = $PublicUrl.TrimEnd('/')
# Only schema, name (lowcase) or IPv4 and port: the value enters the nginx Host map and identity configuration.
if ($PublicUrl -cnotmatch '^https?://(?<host>[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*)(:(?<port>[0-9]{1,5}))?$') { Fail "DATACUBE_PUBLIC_URL inválido: use http(s)://nome-em-minusculas:porta ou http://IP:porta, sem caminho (ex.: http://datacube.casa.exemplo:$Port)." }
$publicHostName = $Matches['host']
if ($Matches['port'] -and ([int]$Matches['port'] -lt 1 -or [int]$Matches['port'] -gt 65535)) { Fail 'DATACUBE_PUBLIC_URL inválido: porta fora de 1 a 65535.' }
if ($PublicUrl -match '^http://.*:80$') { $PublicUrl = $PublicUrl.Substring(0, $PublicUrl.Length - 3) }
elseif ($PublicUrl -match '^https://.*:443$') { $PublicUrl = $PublicUrl.Substring(0, $PublicUrl.Length - 4) }
if (-not $BindAddress) { $BindAddress = if ($publicHostName -eq '127.0.0.1') { '127.0.0.1' } else { '0.0.0.0' } }
if ($BindAddress -notmatch '^(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}$') { Fail 'DATACUBE_BIND inválido: use um endereço IPv4 deste computador (ex.: 0.0.0.0 ou 127.0.0.1).' }

# --------------------------------------------------------------------------------------------------------------
# Measurements. Each Probe-<name> returns a value or 'unknown'. With DATACUBE_DOCTOR_FACTS, the values come from the file.
# --------------------------------------------------------------------------------------------------------------
function Invoke-Docker {
    # Run the docker by returning the output (stderr discarded) and leaving the code in $script:DockerExit.
    $output = & docker @args 2>$null
    $script:DockerExit = $LASTEXITCODE
    return $output
}

function Probe-DockerPresent { if (Get-Command docker -ErrorAction SilentlyContinue) { 'yes' } else { 'no' } }
function Probe-DockerReachable { $null = Invoke-Docker info; if ($script:DockerExit -eq 0) { 'yes' } else { 'no' } }
function Probe-ComposeVersion {
    $v = Invoke-Docker compose version --short
    if ($script:DockerExit -ne 0 -or -not $v) { return 'unknown' }
    return ([string]($v | Select-Object -First 1)).Trim().TrimStart('v')
}
function Probe-VmMemoryMib {
    $b = Invoke-Docker info --format '{{.MemTotal}}'
    if ($script:DockerExit -ne 0 -or -not $b) { return 'unknown' }
    $n = 0L
    if ([long]::TryParse(([string]($b | Select-Object -First 1)).Trim(), [ref]$n)) { return [string][long]([math]::Floor($n / 1MB)) }
    return 'unknown'
}
function Probe-DockerArch {
    $a = Invoke-Docker info --format '{{.Architecture}}'
    if ($script:DockerExit -ne 0 -or -not $a) { return 'unknown' }
    switch (([string]($a | Select-Object -First 1)).Trim()) {
        { $_ -in 'x86_64', 'amd64' } { return 'amd64' }
        { $_ -in 'aarch64', 'arm64' } { return 'arm64' }
        default { return $_ }
    }
}
# Memory that the containers of this installation already occupy: in a restort or an update it becomes free again, then
# counts as available (without that, those who update with the installation on were always refused).
function Probe-OwnUsedMib {
    $ids = @(Invoke-Docker ps -q --filter "label=com.docker.compose.project=$Project" | Where-Object { $_ })
    if ($script:DockerExit -ne 0 -or $ids.Count -eq 0) { return 0 }
    $total = 0.0
    foreach ($line in @(Invoke-Docker stats --no-stream --format '{{.MemUsage}}' @ids)) {
        if ([string]$line -match '^\s*([0-9.]+)\s*([KMG]i?B|B)') {
            $n = [double]$Matches[1]
            switch -regex ($Matches[2]) { '^G' { $total += $n * 1024 } '^M' { $total += $n } '^K' { $total += $n / 1024 } }
        }
    }
    return [long]$total
}
function Probe-HostAvailableMib {
    try {
        $m = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -ErrorAction Stop
        return [string]([long]$m.AvailableMBytes + (Probe-OwnUsedMib))
    } catch { return 'unknown' }
}
function Probe-DiskFreeGib {
    try {
        $p = $DatacubeHome
        while (-not (Test-Path -LiteralPath $p) -and (Split-Path -Parent $p)) { $p = Split-Path -Parent $p }
        $root = [System.IO.Path]::GetPathRoot((Resolve-Path -LiteralPath $p).ProviderPath)
        return [string][long]([math]::Floor((New-Object System.IO.DriveInfo($root)).AvailableFreeSpace / 1GB))
    } catch { return 'unknown' }
}
function Probe-PortBusy {
    $listener = $null
    try {
        $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
        $listener.Start()
        return 'no'
    } catch { return 'yes' } finally { if ($listener) { $listener.Stop() } }
}
function Probe-PortOurs {
    $ids = Invoke-Docker ps -q --filter "label=com.docker.compose.project=$Project" --filter 'label=com.docker.compose.service=egress' --filter 'status=running'
    # It also recognizes the previous installation, whose door still belongs to the gateway, before the upgrade.
    if (-not $ids) { $ids = Invoke-Docker ps -q --filter "label=com.docker.compose.project=$Project" --filter 'label=com.docker.compose.service=gateway' --filter 'status=running' }
    if ($ids) { 'yes' } else { 'no' }
}
function Probe-OsKind { 'windows' }

$Facts = $null
if ($env:DATACUBE_DOCTOR_FACTS) {
    $Facts = @{}
    foreach ($line in (Get-Content -Encoding UTF8 -LiteralPath $env:DATACUBE_DOCTOR_FACTS)) {
        $eq = $line.IndexOf('=')
        if ($eq -gt 0) { $Facts[$line.Substring(0, $eq)] = $line.Substring($eq + 1).Trim() }
    }
}
function Get-Fact([string]$Name) {
    if ($null -ne $Facts) {
        if ($Facts.ContainsKey($Name) -and $Facts[$Name]) { return [string]$Facts[$Name] }
        return 'unknown'
    }
    switch ($Name) {
        'docker_present' { return (Probe-DockerPresent) }
        'docker_reachable' { return (Probe-DockerReachable) }
        'compose_version' { return (Probe-ComposeVersion) }
        'vm_memory_mib' { return (Probe-VmMemoryMib) }
        'docker_arch' { return (Probe-DockerArch) }
        'host_available_mib' { return (Probe-HostAvailableMib) }
        'disk_free_gib' { return (Probe-DiskFreeGib) }
        'port_busy' { return (Probe-PortBusy) }
        'port_ours' { return (Probe-PortOurs) }
        'os_kind' { return (Probe-OsKind) }
    }
    return 'unknown'
}

function Test-Number([string]$Value) { return $Value -match '^[0-9]+$' }
function Format-Gib([double]$Mib) { return ([math]::Round($Mib / 1024, 1)).ToString('0.0', [System.Globalization.CultureInfo]::InvariantCulture).Replace('.', ',') }
function Test-VersionGe([string]$A, [string]$B) {
    $pa = $A.Split('.'); $pb = $B.Split('.')
    for ($i = 0; $i -lt 3; $i++) {
        $x = 0; $y = 0
        if ($i -lt $pa.Length) { $null = [int]::TryParse(($pa[$i] -replace '[^0-9].*$', ''), [ref]$x) }
        if ($i -lt $pb.Length) { $null = [int]::TryParse(($pb[$i] -replace '[^0-9].*$', ''), [ref]$y) }
        if ($x -gt $y) { return $true }
        if ($x -lt $y) { return $false }
    }
    return $true
}

# --------------------------------------------------------------------------------------------------------------
# doctor
# --------------------------------------------------------------------------------------------------------------
$script:Hard = 0   # impediments that no option bypasses (without Docker, Ancient Compose, busy door)
$script:Soft = 0   # insufficient resources (RAM, VM limit, disk): `up --force` takes the risk
function Note-Ok([string]$Text) { Say "  [ok]       $Text" }
function Note-Warn([string]$Text) { Say "  [aviso]    $Text" }
function Note-Hard([string]$Text) { Say "  [RECUSADO] $Text"; $script:Hard++ }
function Note-Soft([string]$Text) { Say "  [RECUSADO] $Text"; $script:Soft++ }

function Write-VmSuggestion {
    switch (Get-Fact 'os_kind') {
        { $_ -in 'windows', 'wsl' } {
            Say '             Sugestão (o Datacube não altera esta configuração): crie ou edite %UserProfile%\.wslconfig com'
            Say '             as linhas "[wsl2]" e "memory=7GB", rode "wsl --shutdown" e abra o Docker Desktop de novo.'
        }
        'macos' { Say '             Sugestão: no Docker Desktop, aumente "Memory" em Settings > Resources (4 GB ou mais).' }
        default { Say '             O Docker no Linux usa a memória do próprio computador: libere memória e rode de novo.' }
    }
}

function Invoke-Doctor {
    Import-ComputeEnvironment
    Assert-LakebasePort
    $script:Hard = 0; $script:Soft = 0
    Say 'Verificando este computador para o perfil compacto (API, PostgreSQL, Polaris, SeaweedFS, coletor e gateway)...'

    if ((Get-Fact 'docker_present') -ne 'yes') {
        Note-Hard 'Docker não encontrado. Instale o Docker Engine (Linux) ou o Docker Desktop (Windows e macOS) e rode de novo.'
    } elseif ((Get-Fact 'docker_reachable') -ne 'yes') {
        Note-Hard 'O Docker está instalado, mas não responde. Abra o Docker Desktop (ou inicie o serviço do Docker) e rode de novo.'
    } else {
        Note-Ok 'Docker responde.'
        $cv = Get-Fact 'compose_version'
        if ($cv -eq 'unknown') {
            Note-Hard "Docker Compose não encontrado. O Datacube precisa do plugin Compose $ReqCompose ou mais novo (docker compose)."
        } elseif (Test-VersionGe $cv $ReqCompose) {
            Note-Ok "Docker Compose $cv (mínimo $ReqCompose)."
        } else {
            Note-Hard "Docker Compose $cv é antigo demais: o Datacube precisa de $ReqCompose ou mais novo (recurso include). Atualize o Docker."
        }
        $vm = Get-Fact 'vm_memory_mib'
        if (-not (Test-Number $vm)) {
            Note-Warn 'Não consegui medir o teto de memória da VM do Docker.'
        } elseif ([long]$vm -lt $ReqVmMib) {
            Note-Soft "O Docker só pode usar $(Format-Gib $vm) GiB de memória (teto da VM/WSL); o perfil compacto precisa de $(Format-Gib $ReqVmMib) GiB."
            Write-VmSuggestion
        } else {
            Note-Ok "Teto de memória do Docker: $(Format-Gib $vm) GiB (precisa de $(Format-Gib $ReqVmMib))."
        }
        $arch = Get-Fact 'docker_arch'
        if ($arch -ne 'amd64' -and $arch -ne 'unknown') {
            Note-Warn "Arquitetura ${arch}: as imagens do perfil compacto estão certificadas só para linux/amd64."
        }
    }

    # F2: already open door does not dispense the RAM conference for new processes.
    $ram = Get-Fact 'host_available_mib'
    if (-not (Test-Number $ram)) {
        Note-Warn 'Não consegui medir a RAM disponível deste computador.'
    } elseif ([long]$ram -lt $ReqRamMib) {
        Note-Soft "RAM disponível: $(Format-Gib $ram) GiB; o perfil compacto precisa de pelo menos $(Format-Gib $ReqRamMib) GiB livres. Feche programas pesados e rode de novo."
    } elseif ([long]$ram -lt $ComfortRamMib) {
        Note-Warn "RAM disponível: $(Format-Gib $ram) GiB: passa no requisito conservador (precisa de $(Format-Gib $ReqRamMib)), mas sem folga (o confortável é 2 vezes o pico medido: $(Format-Gib $ComfortRamMib) GiB)."
    } else {
        Note-Ok "RAM disponível: $(Format-Gib $ram) GiB (precisa de $(Format-Gib $ReqRamMib))."
    }

    $disk = Get-Fact 'disk_free_gib'
    if (-not (Test-Number $disk)) {
        Note-Warn 'Não consegui medir o espaço livre em disco.'
    } elseif ([long]$disk -lt $ReqDiskGib) {
        Note-Soft "Espaço livre em disco: $disk GiB; o perfil compacto precisa de pelo menos $ReqDiskGib GiB (imagens, cache e dados)."
    } else {
        Note-Ok "Espaço livre em disco: $disk GiB (precisa de $ReqDiskGib)."
    }

    $busy = Get-Fact 'port_busy'
    if ($busy -eq 'yes') {
        if ((Get-Fact 'port_ours') -eq 'yes') {
            Note-Ok "Porta 127.0.0.1:$Port em uso por esta própria instalação."
        } else {
            Note-Hard "A porta 127.0.0.1:$Port está em uso por outro programa. Libere-a ou escolha outra com DATACUBE_PORT."
        }
    } elseif ($busy -eq 'no') {
        Note-Ok "Porta 127.0.0.1:$Port livre."
    } else {
        Note-Warn "Não consegui verificar a porta 127.0.0.1:$Port."
    }

    if ($script:Hard -gt 0) {
        Say "Resultado: RECUSADO ($($script:Hard) impedimento(s) que não dá para contornar)."
        return $false
    }
    if ($script:Soft -gt 0) {
        Say 'Resultado: RECUSADO (recursos insuficientes). Use "up --force" só se aceitar o risco de lentidão ou falta de memória.'
        return $false
    }
    Say 'Resultado: APROVADO.'
    return $true
}

# -----
# Installation
# --------------------------------------------------------------------------------------------------------------
# DATACUBE_COMPOSE_EXTRA: an additional Compose file, only from the F1 gate (gate.ps1): that's how the API starts to trust the test emitter during the gate.
function Get-ComposeFileArgs {
    $files = @('-f', $ComposeFile)
    # Module opt-in "external sources" (DAT-78/DAT-145): compact.yaml uses include and the override does not enter on it; therefore the
    # explicit list of the same service files (read from compact.yaml itself) plus the override of the connector.
    if ($script:ExternalSourcesOn -or $script:DevModeOn -or $script:LakebaseManaged) {
        $files = @()
        foreach ($m in [regex]::Matches((Get-Content -Raw -Encoding UTF8 -LiteralPath $ComposeFile), '(?m)^\s*-\s*path:\s*(\S+)')) {
            $files += @('-f', (Join-Path (Split-Path -Parent $ComposeFile) $m.Groups[1].Value))
        }
        if ($script:ExternalSourcesOn) { $files += @('-f', (Join-Path $RepoDir 'connectors\database\compose.yaml')) }
        if ($script:DevModeOn) { $files += @('-f', (Join-Path $DistDir 'compose\dev.yaml')) }
        if ($script:LakebaseManaged) {
            $files += @('-f', (Join-Path $DistDir 'compose\lakebase.yaml'))
            if ($script:DevModeOn) { $files += @('-f', (Join-Path $DistDir 'compose\lakebase-dev.yaml')) }
            $files += @('--profile', 'lakebase')
        }
    }
    # The identity engine reads the configuration only when it starts: its digest causes Compose to recreate it when it changes.
    $idpConfig = Join-Path $DatacubeHome 'secrets\dex_config'
    $env:DATACUBE_IDP_CONFIG_DIGEST = if (Test-Path -LiteralPath $idpConfig) { (Get-FileHash -Algorithm SHA256 -LiteralPath $idpConfig).Hash.ToLowerInvariant() } else { '' }
    # The Datacube Database archiver is a long process and reads your scripts only when you start: their digest makes Compose recreate it when they change.
    $lbScripts = @('lakebase-archiver.sh', 'lakebase-pitr-restore.sh') | ForEach-Object { Join-Path $DistDir "compose\config\$_" }
    $env:DATACUBE_LAKEBASE_SCRIPTS_DIGEST = if (@($lbScripts | Where-Object { Test-Path -LiteralPath $_ }).Count -eq 2) {
        $lbBytes = [byte[]]@(); foreach ($f in $lbScripts) { $lbBytes += [System.IO.File]::ReadAllBytes($f) }
        $lbSha = [System.Security.Cryptography.SHA256]::Create()
        try { (($lbSha.ComputeHash($lbBytes) | ForEach-Object { $_.ToString('x2') }) -join '') } finally { $lbSha.Dispose() }
    } else { '' }
    if ($env:DATACUBE_COMPOSE_EXTRA) { $files += @('-f', $env:DATACUBE_COMPOSE_EXTRA) }
    return $files
}
function Invoke-Compose {
    # Output of the docker compose goes straight to the console; the code is in $script:ComposeExit.
    if ($args.Count -gt 0 -and $args[0] -eq 'run' -and $args -contains 'runtime-register') { Write-PlatformEnvSnapshot }
    $files = Get-ComposeFileArgs
    & docker compose --project-name $Project @files @args
    $script:ComposeExit = $LASTEXITCODE
}
function Invoke-ComposeQuiet {
    $files = Get-ComposeFileArgs
    $output = & docker compose --project-name $Project @files @args 2>$null
    $script:ComposeExit = $LASTEXITCODE
    return $output
}

# DAT-154 / DAT-171: expects a service to stay healthy (within seconds in the specified environment variable, standard 600 s), warning progress every minute.
# The dispatcher depends on socket-proxy and Polaris; with Docker busy (as soon as built, backup or wsl --shutdown) the proxy and Polaris take a few
# minutes to respond. Return $true if healthy, $false if the deadline is over.
function Wait-ServiceHealthy([string]$Service, [string]$Label, [string]$TimeoutVar, [string]$Reason) {
    $custom = [Environment]::GetEnvironmentVariable($TimeoutVar)
    $limit = if ($custom) { [int]$custom } else { 600 }
    $deadline = [DateTime]::UtcNow.AddSeconds($limit)
    $nextNote = [DateTime]::UtcNow.AddSeconds(60)
    while ($true) {
        $id = @(Invoke-ComposeQuiet ps -q $Service) | Where-Object { $_ } | Select-Object -First 1
        if ($id) {
            $state = Invoke-Docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' $id
            if (([string]($state | Select-Object -First 1)).Trim() -in @('running healthy', 'running none')) { return $true }
        }
        if ([DateTime]::UtcNow -ge $deadline) { return $false }
        if ([DateTime]::UtcNow -ge $nextNote) { Say ("  aguardando {0} ({1}; pode levar alguns minutos, prazo de {2} s)..." -f $Label, $Reason, $limit); $nextNote = [DateTime]::UtcNow.AddSeconds(60) }
        Start-Sleep -Seconds 5
    }
}
function Wait-SocketProxyHealthy { return (Wait-ServiceHealthy 'socket-proxy' 'o socket-proxy iniciar' 'DATACUBE_PROXY_TIMEOUT' 'confere os volumes de runtime') }
# DAT-171: Polaris takes 3 to 5 min to get healthy with the Docker disk under I/O pressure; the backup reconnect waits up to 10 min (DATACUBE_POLARIS_TIMEOUT).
function Wait-PolarisHealthy { return (Wait-ServiceHealthy 'polaris' 'o Polaris ficar saudável' 'DATACUBE_POLARIS_TIMEOUT' 'catálogo Iceberg sob I/O lento') }

# DAT-154: Up everything and hopes to be healthy. If you fail, wait for socket-proxy and try again (the dispatcher stays in Created while the proxy is
# not healthy and compose gives up). $script:ComposeExit brings the final result; $script:ComposeRecovered gets $true when the second attempt worked.
# A service that stayed in Created (the dispatcher, when the proxy took longer) is also flawed: the up does not say "ready" with it stopped.
function Test-AnyServiceCreated {
    $created = @(Invoke-ComposeQuiet ps -a --status created -q) | Where-Object { $_ }
    return [bool]$created
}
function Invoke-ComposeUpAll {
    $script:ComposeRecovered = $false
    if (-not (Initialize-LakebaseServices)) { $script:ComposeExit = 1; return }
    Invoke-Compose up -d --wait --wait-timeout 300
    if ($script:ComposeExit -eq 0 -and -not (Test-AnyServiceCreated)) { return }
    Say 'Nem todos os serviços ficaram saudáveis a tempo; aguardando o proxy do Docker (até alguns minutos com o Docker ocupado)...'
    if (-not (Wait-SocketProxyHealthy)) { Say 'O proxy do Docker (socket-proxy) não ficou saudável no prazo.'; $script:ComposeExit = 1; return }
    if (-not (Wait-PolarisHealthy)) { Say 'O Polaris não ficou saudável no prazo.'; $script:ComposeExit = 1; return }
    Say 'Proxy e Polaris saudáveis; subindo de novo o que ficou para trás (despachante)...'
    Invoke-Compose up -d --wait --wait-timeout 300
    if ($script:ComposeExit -eq 0 -and (Test-AnyServiceCreated)) { $script:ComposeExit = 1 }
    if ($script:ComposeExit -eq 0) { $script:ComposeRecovered = $true }
}

# Dev mode (opt-in, persistent): connected when there is $DATACUBE_HOME\modo-dev (`datacube dev on`). Checkout code is linked to
# API and dispatcher containers (compose\dev.yaml) and their images are only remade when DATACUBE_DEV_DEPS changes.
$script:DevModeOn = $false
function Get-ShortSha256([string]$Text) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { $bytes = $sha.ComputeHash($Utf8NoBom.GetBytes($Text)) } finally { $sha.Dispose() }
    return ((($bytes | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 12))
}
function Initialize-DevMode {
    $script:DevModeOn = $false
    if (-not (Test-Path -LiteralPath (Join-Path $DatacubeHome 'modo-dev'))) { return }
    Assert-NotReleaseForDev
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail 'modo dev: precisa do git para saber a versão do código e das dependências.' }
    $head = & git -C $RepoDir rev-parse --short=12 HEAD 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $head) { Fail "modo dev: $RepoDir não é um checkout git." }
    # Dependencies = what enters the bottom layers of the images: npm manifests, Dockerfiles and adapters\ (Python locks, bundles).
    # Changed and uncommitted files also count (git status), never to use old dependencies.
    $depsPaths = @('platform/package-lock.json', 'platform/Dockerfile', 'distribution/dispatcher.Dockerfile', 'adapters', ':(glob)platform/**/package.json')
    $deps = (@(& git -C $RepoDir ls-files -s -- @depsPaths) + @(& git -C $RepoDir status --porcelain -- @depsPaths)) -join "`n"
    $env:DATACUBE_DEV_DEPS = Get-ShortSha256 $deps
    $commit = ([string]($head | Select-Object -First 1)).Trim()
    $dirty = @(& git -C $RepoDir status --porcelain -- platform workers adapters) | Where-Object { $_ }
    if ($dirty) { $commit = "$commit-" + (Get-ShortSha256 ((@(& git -C $RepoDir diff HEAD -- platform workers adapters)) -join "`n")) }
    $env:DATACUBE_DEV_COMMIT = $commit
    # socket-proxy takes minutes to start: it only gets the hash of the code it loads (the same list of atualizar.ps1, $DevProxyCodePaths), not
    # commit it, for `up`, `backup` and `dev atualizar` only recreate it when this code changes.
    $proxyPaths = @('workers/dispatcher/src/proxy-main.ts', 'workers/dispatcher/src/docker-proxy.ts', 'workers/dispatcher/src/docker-policy.ts', 'workers/dispatcher/src/compact.ts', 'workers/dispatcher/src/profiles.ts', 'workers/dispatcher/src/runtime-stamps.ts', 'platform/contracts-ts/src/canonical.ts', 'adapters')
    $env:DATACUBE_DEV_PROXY_CODE = Get-ShortSha256 ((@(& git -C $RepoDir ls-files -s -- @proxyPaths) + @(& git -C $RepoDir diff HEAD -- @proxyPaths)) -join "`n")
    $lakebasePaths = @('platform/installation/src/lakebase-connect.ts', 'platform/backup/src/gate.ts', 'platform/contracts-ts/src/patterns.ts')
    $env:DATACUBE_DEV_LAKEBASE_CODE = Get-ShortSha256 ((@(& git -C $RepoDir ls-files -s -- @lakebasePaths) + @(& git -C $RepoDir diff HEAD -- @lakebasePaths)) -join "`n")
    $env:DATACUBE_SOURCE_ROOT = $RepoDir.Replace([char]92, '/')
    # Mounting point of the node_modules volume within the read-only connected code: it must exist in checkout (ignored by git).
    New-Item -ItemType Directory -Force -Path (Join-Path $RepoDir 'platform\node_modules') | Out-Null
    $script:DevModeOn = $true
}
# Check the datacube.dev-deps label set by dev.yaml when building the API and dispatcher images.
function Test-DevImagesCurrent {
    $dispatcherImage = if ($script:ExternalSourcesOn) { 'datacube-dispatcher-database:local' } else { 'datacube-dispatcher:local' }
    foreach ($image in @('datacube-api:local', $dispatcherImage)) {
        # No double quotes in the argument (PowerShell 5.1 loses them when calling the docker): labels come in JSON and the value is read here.
        $labels = Invoke-Docker image inspect $image --format '{{json .Config.Labels}}'
        if ($script:DockerExit -ne 0) { return $false }
        $value = ''
        try { $parsed = ([string]($labels | Select-Object -First 1)) | ConvertFrom-Json; if ($parsed -and $parsed.PSObject.Properties['datacube.dev-deps']) { $value = [string]$parsed.'datacube.dev-deps' } } catch { $value = '' }
        if ($value -ne $env:DATACUBE_DEV_DEPS) { return $false }
    }
    return $true
}
function Invoke-Dev {
    $action = if ($Rest.Count -ge 1) { $Rest[0] } else { 'status' }
    $flag = Join-Path $DatacubeHome 'modo-dev'
    switch ($action) {
        'on' { Assert-NotReleaseForDev; New-Item -ItemType Directory -Force -Path $DatacubeHome | Out-Null; Write-TextFile $flag ''; Say "Modo dev ligado: o próximo `"up`" liga o código de $RepoDir aos contêineres da API e do despachante." }
        'off' { Remove-Item -LiteralPath $flag -Force -ErrorAction SilentlyContinue; Say 'Modo dev desligado: o próximo "up" volta a copiar o código para as imagens.' }
        'status' { if (Test-Path -LiteralPath $flag) { Say "Modo dev: ligado ($RepoDir)."; Write-DevStatusExtra } else { Say 'Modo dev: desligado.' } }
        'atualizar' { Invoke-DevAtualizar }
        'vigiar' { Invoke-DevVigiar }
        default { Fail 'uso: datacube dev on | off | status | atualizar | vigiar [iniciar | parar]' }
    }
}

function New-RandomHex {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return (($bytes | ForEach-Object { $_.ToString('x2') }) -join '')
}
function Write-TextFile([string]$Path, [string]$Text) {
    try { [System.IO.File]::WriteAllText($Path, $Text, $Utf8NoBom) }
    catch { Fail 'não foi possível gravar o arquivo de configuração; confira as permissões e o espaço livre. A operação não foi concluída.' }
}

function Get-DatacubeVersion {
    if ($script:ReleaseMode) { return (Get-ReleaseVersion) }
    $base = '0.0.0'
    try {
        $pkg = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $RepoDir 'platform\package.json') | ConvertFrom-Json
        if ($pkg.version) { $base = [string]$pkg.version }
    } catch { }
    $sha = ''
    if (Get-Command git -ErrorAction SilentlyContinue) {
        $out = & git -C $RepoDir rev-parse --short=7 HEAD 2>$null
        if ($LASTEXITCODE -eq 0 -and $out) { $sha = ([string]($out | Select-Object -First 1)).Trim() }
    }
    if (-not $sha) { $sha = 'local' }
    return "$base-$sha"
}

# External sources (DAT-78, DAT-145): opt-in module that PERSISTE between updates. Connected when there is $DATACUBE_HOME\fontes-externas.env
# (NOME=value lines; DATACUBE_DATABASE_DESTINATIONS only, pattern [], DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE, false pattern, and DATACUBE_CUSTOM_CONNECTORS, off pattern; no secrets).
# Remove the file shuts down the module in the next up. The gateway key is generated once in secret\database_egress_key.
$script:ExternalSourcesOn = $false
function Initialize-ExternalSources {
    $script:ExternalSourcesOn = $false
    $file = Join-Path $DatacubeHome 'fontes-externas.env'
    if (-not (Test-Path -LiteralPath $file)) { return }
    $values = @{ DATACUBE_DATABASE_DESTINATIONS = '[]'; DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE = 'false'; DATACUBE_CUSTOM_CONNECTORS = 'off' }
    foreach ($line in (Get-Content -Encoding UTF8 -LiteralPath $file)) {
        $t = $line.Trim()
        if (-not $t -or $t.StartsWith('#')) { continue }
        $i = $t.IndexOf('=')
        $name = if ($i -gt 0) { $t.Substring(0, $i).Trim() } else { '' }
        if (-not $values.ContainsKey($name)) { Fail "fontes-externas.env: linha inválida ou variável não permitida ($name)." }
        $values[$name] = $t.Substring($i + 1).Trim()
    }
    if ($values.DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE -notin 'true', 'false') { Fail 'fontes-externas.env: DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE deve ser true ou false.' }
    if ($values.DATACUBE_CUSTOM_CONNECTORS -notin 'on', 'off') { Fail 'fontes-externas.env: DATACUBE_CUSTOM_CONNECTORS deve ser on ou off.' }
    $env:DATACUBE_CUSTOM_CONNECTORS = $values.DATACUBE_CUSTOM_CONNECTORS
    $env:DATACUBE_DATABASE_DESTINATIONS = $values.DATACUBE_DATABASE_DESTINATIONS
    $env:DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE = $values.DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE
    $env:DATACUBE_SOURCE_ROOT = $RepoDir.Replace([char]92, '/')
    $keyFile = Join-Path (Join-Path $DatacubeHome 'secrets') 'database_egress_key'
    if (-not (Test-Path -LiteralPath $keyFile)) {
        $bytes = New-Object byte[] 32
        $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        New-Item -ItemType Directory -Force -Path $DatacubeHome | Out-Null
        Write-Secret 'database_egress_key' ([Convert]::ToBase64String($bytes))
    }
    # Even if connectors\database\prepare-socket.mjs, without requiring Node: creates the volume of the socket and informs its Linux path.
    $volume = "${Project}_database_egress"
    $null = Invoke-Docker volume create $volume
    if ($script:DockerExit -ne 0) { Fail "não consegui criar o volume $volume." }
    $mount = ([string](Invoke-Docker volume inspect $volume --format '{{.Mountpoint}}' | Select-Object -First 1)).Trim()
    if (-not $mount.StartsWith('/') -or $mount -match '[\r\n:]') { Fail 'fontes externas: o Docker precisa ser Linux (Mountpoint absoluto).' }
    $env:DATACUBE_DATABASE_EGRESS_SOCKET_HOST = "$mount/database-egress.sock"
    $script:ExternalSourcesOn = $true
}

# Git Hosts (DAT-248): $DATACUBE_HOME\git.env with the line DATACUBE_GIT_HOSTS=github.com,gitlab.com (host names, no secrets). The API receives the list and the gateway
# egress-git only lets these hosts pass on port 443. Without the file GitHub is worth. An explicitly empty list shuts down Git.
function Import-GitHosts {
    $file = Join-Path $DatacubeHome 'git.env'
    if (-not (Test-Path -LiteralPath $file)) { return }
    $hosts = ''
    foreach ($line in (Get-Content -Encoding UTF8 -LiteralPath $file)) {
        $t = $line.Trim()
        if (-not $t -or $t.StartsWith('#')) { continue }
        if ($t -notmatch '^DATACUBE_GIT_HOSTS=(.*)$') { Fail 'git.env: linha inválida ou variável não permitida.' }
        $hosts = $Matches[1].Trim()
    }
    if ($hosts -and $hosts -notmatch '^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+(?:\s*,\s*[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+)*$') { Fail 'git.env: DATACUBE_GIT_HOSTS deve ser uma lista de nomes de host separados por vírgula (sem IP, porta ou curinga).' }
    # Windows PowerShell removes the variable when it receives '. Space keeps the list setting empty in Compose.
    $env:DATACUBE_GIT_HOSTS = if ($hosts) { $hosts } else { ' ' }
}

# Platform configuration by .env (DAT-179 T7): $DATACUBE_HOME\.env with NOME=value lines; DATACUBE_PLATFORM_*-names only (Tess model, Decision API, e-mail, OAuth apps).
# runtime-register receives a protected file photo and takes the values to cofre/registro; .env wins and locks the field on the screen.
# Nothing is printed: just the count of variables read.
function Import-PlatformEnv {
    $file = Join-Path $DatacubeHome '.env'
    if (-not (Test-Path -LiteralPath $file)) { return }
    $count = 0
    foreach ($line in (Get-Content -Encoding UTF8 -LiteralPath $file)) {
        $t = $line.Trim()
        if (-not $t -or $t.StartsWith('#')) { continue }
        $i = $t.IndexOf('=')
        $name = if ($i -gt 0) { $t.Substring(0, $i).Trim() } else { '' }
        if ($name -notmatch '^DATACUBE_PLATFORM_[A-Z0-9_]+$') { Fail ".env: linha inválida ou variável não permitida ($name)." }
        $value = $t.Substring($i + 1).Trim()
        if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) { $value = $value.Substring(1, $value.Length - 2) }
        Set-Item -Path "Env:$name" -Value $value
        $count++
    }
    if ($count -gt 0) { Say "  .env: $count variáveis da configuração da plataforma lidas (valores não são exibidos)." }
}

function Write-PlatformEnvSnapshot {
    $dir = Join-Path $DatacubeHome 'secrets'
    Protect-SecretsDirectory $dir
    $snapshot = Join-Path $dir 'platform_env'
    $temporary = Join-Path $dir ('.platform-env-' + [Guid]::NewGuid().ToString('N'))
    $content = New-Object System.Text.StringBuilder
    foreach ($entry in @(Get-ChildItem Env: | Where-Object { $_.Name -match '^DATACUBE_PLATFORM_[A-Z0-9_]+$' -and $_.Name -ne 'DATACUBE_PLATFORM_SECRET_ENV_FILE' } | Sort-Object Name)) {
        $null = $content.Append($entry.Name).Append([char]0).Append($entry.Value).Append([char]0)
    }
    try {
        Write-TextFile $temporary $content.ToString()
        if (Test-Path -LiteralPath $snapshot) { [System.IO.File]::Replace($temporary, $snapshot, [NullString]::Value) }
        else { [System.IO.File]::Move($temporary, $snapshot) }
    } finally { if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force } }
}

function Set-DatacubeEnvironment {
    $env:DATACUBE_PROJECT = $Project
    $env:DATACUBE_HOME = $DatacubeHome.Replace('\', '/')
    $env:DATACUBE_PORT = [string]$Port
    $hostsFile = Join-Path $DatacubeHome 'model-cloud-hosts'
    if ($null -eq $env:DATACUBE_MODEL_CLOUD_HOSTS -and (Test-Path -LiteralPath $hostsFile -PathType Leaf)) {
        $env:DATACUBE_MODEL_CLOUD_HOSTS = [IO.File]::ReadAllText($hostsFile).Trim()
    }
    # Local model (llama.cpp): same idea, each item host:porta.
    $localHostsFile = Join-Path $DatacubeHome 'model-local-hosts'
    if ($null -eq $env:DATACUBE_MODEL_LOCAL_HOSTS -and (Test-Path -LiteralPath $localHostsFile -PathType Leaf)) {
        $env:DATACUBE_MODEL_LOCAL_HOSTS = [IO.File]::ReadAllText($localHostsFile).Trim()
    }
    $env:DATACUBE_PUBLIC_URL = $PublicUrl
    $env:DATACUBE_BIND = $BindAddress
    Import-ComputeEnvironment
    Write-ComputeConfiguration
    # Deleted ledger volume (DAT-35): external, outside backup and purge. Compose does not create external volume, so CLI creates it.
    if (-not $env:DATACUBE_LEDGER_VOLUME) { $env:DATACUBE_LEDGER_VOLUME = "${Project}_ledger" }
    Initialize-LedgerVolume @($env:DATACUBE_LEDGER_VOLUME)
    Initialize-ExternalSources
    Import-PlatformEnv
    Import-GitHosts
    Initialize-DevMode
    if (-not $env:DATACUBE_VERSION) { $env:DATACUBE_VERSION = Get-DatacubeVersion }
    if (-not $env:DATACUBE_API_IMAGE_ID) { $env:DATACUBE_API_IMAGE_ID = '' }
    # No certificate of origin embedded in the image: local ID is stable between identical builds (2nd up without change).
    $env:BUILDX_NO_DEFAULT_ATTESTATIONS = '1'
}

function Get-IcaclsEntries([string]$Path) {
    # ACE lines of the output of icacls (format "account:(flags)" equal in any Windows language). It does not depend on
    # the module: Get-Acl/Set-Acl live in Microsoft.PowerShell.Security, which powershell.exe 5.1 does not load when it inherits
    # PSModulePath from a pwsh 7 (IC runner, terminal PowerShell 7).
    $lines = @(& icacls.exe $Path)
    if ($LASTEXITCODE -ne 0) { return $null }
    # The comma keeps the ARRAY even with one ACE (without it PowerShell delivers the string loose and `.Count` fails in strict mode).
    return , @($lines | Where-Object { $_ -match ':\((?:[A-Z]+\))+' })
}

function Protect-SecretsDirectory([string]$Dir) {
    # The secret folder is left with only the current and uninherited user: the repository's
    # inheritance usually gives "Users" a read and write to "authenticated users". The files created inside inherit this ACL.
    # Impotent: if it is already like this, it does not move (the 2nd up does not change anything). Closed failure if the icacls fails.
    New-Item -ItemType Directory -Force -Path $Dir | Out-Null
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $entries = Get-IcaclsEntries $Dir
    if ($null -ne $entries -and $entries.Count -eq 1 -and $entries[0] -match '\(OI\)\(CI\)\(F\)' -and $entries[0] -notmatch '\(I\)' -and $entries[0].IndexOf($identity.Name, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { return }
    $grant = '*' + $identity.User.Value + ':(OI)(CI)F'
    # /reset erases explicit ACEs (for example a "All" granted before); /inheritance:r cuts the inheritance; /grant:r gives full
    # control only to the SID of the current user (SID avoids depending on the account name).
    foreach ($step in @(@('/reset'), @('/inheritance:r'), @('/grant:r', $grant))) {
        $null = & icacls.exe $Dir @step
        if ($LASTEXITCODE -ne 0) { Fail "não consegui restringir o acesso à pasta de segredos ($Dir): icacls $($step[0]) saiu com código $LASTEXITCODE. Use DATACUBE_HOME numa pasta NTFS do seu usuário." }
    }
    $after = Get-IcaclsEntries $Dir
    if ($null -eq $after -or $after.Count -ne 1 -or $after[0] -notmatch '\(OI\)\(CI\)\(F\)' -or $after[0] -match '\(I\)') {
        Fail "a pasta de segredos ($Dir) não ficou restrita ao usuário atual depois do icacls. Nenhum segredo foi gravado."
    }
}

function Initialize-DatabaseSecrets {
    $dir = Join-Path $DatacubeHome 'secrets'
    $names = 'pg_superuser_password', 'app_password', 'app_database_url', 'admin_database_url'
    if (-not ($names | Where-Object { -not (Test-Path -LiteralPath (Join-Path $dir $_)) })) {
        if (Test-Path -LiteralPath $dir) { Protect-SecretsDirectory $dir }
        return
    }
    # Volume of data from a previous installation without the secrets that created it: generating others would leave the database inaccessible.
    $null = Invoke-Docker volume inspect "${Project}_pgdata"
    if ($script:DockerExit -eq 0) {
        Fail "existe o volume de dados ${Project}_pgdata, mas faltam os segredos em $dir. Restaure a pasta de segredos ou rode `"purge --yes`" para recomeçar (apaga os dados)."
    }
    Say "Gerando os segredos da instalação em $dir (fora do Git)..."
    Protect-SecretsDirectory $dir
    $pg = New-RandomHex
    $app = New-RandomHex
    # No end line break. The folder is already restricted to the current user (Protect-SecretsDirectory) before any write.
    Write-TextFile (Join-Path $dir 'app_password') $app
    Write-TextFile (Join-Path $dir 'app_database_url') "postgres://datacube_app:$app@postgres:5432/datacube"
    Write-TextFile (Join-Path $dir 'admin_database_url') "postgres://postgres:$pg@postgres:5432/datacube"
    Write-TextFile (Join-Path $dir 'pg_superuser_password') $pg
}

function New-RandomBase64 {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return [Convert]::ToBase64String($bytes)
}

# Two HMAC keys of identity (DAT-30): one signs the search cursors, another generates the policy version. The API rejects
# equal keys; each has 32 random bytes on base64. Generated file the file and only if they are missing, then an earlier installation
# wins the keys without touching the database secrets.
function Initialize-KeyFiles {
    $dir = Join-Path $DatacubeHome 'secrets'
    foreach ($name in 'cursor_key', 'policy_key') {
        if (-not (Test-Path -LiteralPath (Join-Path $dir $name))) {
            Protect-SecretsDirectory $dir
            Write-TextFile (Join-Path $dir $name) (New-RandomBase64)
        }
    }
}

# Storage (DAT-33): Polaris database password, realm root secret, Polaris S3 keys and API gateway, STS signature key
# and SeaweedFS IAM configuration (identities, roles, policies and STS) mounted from them. File file and only if
# missing, then a previous installation gains storage without touching the other secrets. s3_iam.json is recreated equal from the parts if it
# disappears. DATACUBE_STS_TOKEN_DURATION and DATACUBE_STS_MAX_SESSION (standard 15m and 1h) are only valid for breeding and are used for testing
# who need short temporary credentials (IC uses 60s).
function Write-Secret([string]$Name, [string]$Value) {
    $dir = Join-Path $DatacubeHome 'secrets'
    Protect-SecretsDirectory $dir
    Write-TextFile (Join-Path $dir $Name) $Value
}

function Write-IamConfig {
    $dir = Join-Path $DatacubeHome 'secrets'
    $tokenDuration = if ($env:DATACUBE_STS_TOKEN_DURATION) { $env:DATACUBE_STS_TOKEN_DURATION } else { '15m' }
    $maxSession = if ($env:DATACUBE_STS_MAX_SESSION) { $env:DATACUBE_STS_MAX_SESSION } else { '1h' }
    if ($tokenDuration -notmatch '^[0-9]+[smh]$') { Fail 'DATACUBE_STS_TOKEN_DURATION inválida: use um número e s, m ou h (por exemplo 15m).' }
    if ($maxSession -notmatch '^[0-9]+[smh]$') { Fail 'DATACUBE_STS_MAX_SESSION inválida: use um número e s, m ou h (por exemplo 1h).' }
    $read = { param([string]$Name) ([System.IO.File]::ReadAllText((Join-Path $dir $Name))).Trim() }
    $actions = @('Read', 'List', 'Write', 'Tagging')
    $trust = { param([string]$User) [ordered]@{ Version = '2012-10-17'; Statement = @([ordered]@{ Effect = 'Allow'; Principal = [ordered]@{ AWS = "arn:aws:iam::000000000000:user/$User" }; Action = 'sts:AssumeRole' }) } }
    $config = [ordered]@{
        identities = @(
            [ordered]@{ name = 'datacube-polaris'; credentials = @([ordered]@{ accessKey = (& $read 's3_polaris_access_key'); secretKey = (& $read 's3_polaris_secret_key') }); actions = $actions },
            [ordered]@{ name = 'datacube-gateway'; credentials = @([ordered]@{ accessKey = (& $read 's3_gateway_access_key'); secretKey = (& $read 's3_gateway_secret_key') }); actions = $actions }
        )
        sts = [ordered]@{ tokenDuration = $tokenDuration; maxSessionLength = $maxSession; issuer = 'datacube-sts'; signingKey = (& $read 'sts_signing_key') }
        roles = @(
            [ordered]@{ roleName = 'DatacubeWarehouse'; roleArn = 'arn:aws:iam::000000000000:role/DatacubeWarehouse'; trustPolicy = (& $trust 'datacube-polaris'); attachedPolicies = @('DatacubeWarehouse') },
            [ordered]@{ roleName = 'DatacubeReader'; roleArn = 'arn:aws:iam::000000000000:role/DatacubeReader'; trustPolicy = (& $trust 'datacube-gateway'); attachedPolicies = @('DatacubeReadOnly') }
        )
        policies = @(
            [ordered]@{ name = 'DatacubeWarehouse'; document = [ordered]@{ Version = '2012-10-17'; Statement = @([ordered]@{ Effect = 'Allow'; Action = @('s3:*'); Resource = @('arn:aws:s3:::datacube', 'arn:aws:s3:::datacube/warehouse/*') }) } },
            [ordered]@{ name = 'DatacubeReadOnly'; document = [ordered]@{ Version = '2012-10-17'; Statement = @([ordered]@{ Effect = 'Allow'; Action = @('s3:GetObject'); Resource = @('arn:aws:s3:::datacube/*') }) } }
        )
    }
    Protect-SecretsDirectory $dir
    Write-TextFile (Join-Path $dir 's3_iam.json') (($config | ConvertTo-Json -Depth 10 -Compress) + "`n")
}

function Initialize-StorageFiles {
    $dir = Join-Path $DatacubeHome 'secrets'
    # The volume of the Polaris state saves the realm already prepared with the root secret: generating another after losing it would leave the catalog inaccessible.
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'polaris_root_secret'))) {
        $null = Invoke-Docker volume inspect "${Project}_polaris_state"
        if ($script:DockerExit -eq 0) {
            Fail "existe o volume ${Project}_polaris_state (realm do Polaris já preparado), mas falta $dir\polaris_root_secret. Restaure o arquivo ou rode `"purge --yes`" para recomeçar (apaga os dados)."
        }
    }
    foreach ($name in 'polaris_db_password', 'polaris_root_secret', 's3_polaris_access_key', 's3_polaris_secret_key', 's3_gateway_access_key', 's3_gateway_secret_key') {
        if (-not (Test-Path -LiteralPath (Join-Path $dir $name))) { Write-Secret $name (New-RandomHex) }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'sts_signing_key'))) { Write-Secret 'sts_signing_key' (New-RandomBase64) }
    if (-not (Test-Path -LiteralPath (Join-Path $dir 's3_iam.json'))) { Write-IamConfig }
}

function Initialize-Secrets {
    Initialize-BrowserIdentity
    Initialize-DatabaseSecrets
    Initialize-F2Files
    Initialize-KeyFiles
    Initialize-StorageFiles
    Initialize-LakebaseSecrets
}

function Write-InstallationInfo {
    $file = Join-Path $DatacubeHome 'installation.json'
    # Mounted in the API for read only (new version and progress of the update, recorded by CLI).
    New-Item -ItemType Directory -Force -Path (Join-Path $DatacubeHome 'updates') | Out-Null
    $id = ''; $atJson = ''
    if (Test-Path -LiteralPath $file) {
        try {
            $raw = Get-Content -Raw -Encoding UTF8 -LiteralPath $file
            $old = $raw | ConvertFrom-Json
            $id = [string]$old.installationId
            # PS7 converts ISO to DateTime; preserving the literal JSON prevents culture, spindle and loss of accuracy.
            $timestamp = [regex]::Match($raw, '"installedAt"\s*:\s*("(?:\\.|[^"\\])*")')
            if ($timestamp.Success -and $timestamp.Groups[1].Value -ne '""') { $atJson = $timestamp.Groups[1].Value }
        } catch { }
    }
    if (-not $id) { $id = 'inst-' + (New-RandomHex).Substring(0, 16) }
    if (-not $atJson) { $atJson = '"' + [DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [System.Globalization.CultureInfo]::InvariantCulture) + '"' }
    Write-TextFile $file ('{"installationId":"' + $id + '","installedAt":' + $atJson + ',"version":"' + $env:DATACUBE_VERSION + '","profile":"compact"}' + "`n")
}

function Test-ApiReady {
    $null = Invoke-ComposeQuiet exec -T api node -e "fetch('http://127.0.0.1:8080/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
    return ($script:ComposeExit -eq 0)
}

# DAT-188: nginx only reads the configuration when starting; the new file mounted on the container is not worth up to a reload. Choose: validate with `nginx
# -t` (in a disposable container with new configuration, same image and networks) and then `nginx -s reload` in the air gateway only. If validation fails,
# nothing is touched and the gateway follows with the previous configuration. Recreating the container (hash no environment) would knock down the gateway for a few
# seconds and, with invalid configuration, would leave it in a restart loop; the reload does not have these two problems. The applied hash is in $DATACUBE_HOME\gateway-conf.sha.
function Get-GatewayConfHash {
    $parts = foreach ($f in @((Join-Path $RepoDir 'distribution\compose\config\nginx.conf'), (Join-Path $DatacubeHome 'gateway-origin.conf'))) {
        if (Test-Path -LiteralPath $f) { (Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash } else { 'ausente' }
    }
    return (Get-ShortSha256 ($parts -join "`n"))
}
function Test-GatewayConfig {
    $null = Invoke-Compose run --rm --no-deps -T --entrypoint nginx gateway -t
    return ($script:ComposeExit -eq 0)
}
# Validate gateway configuration before any change in it (used also before the full `up` recreate the gateway).
function Assert-GatewayConfigValid {
    if (-not (Test-GatewayConfig)) { Fail 'a configuração nova do gateway (nginx.conf) é inválida; o gateway no ar segue com a anterior e nada foi alterado.' }
}
function Sync-GatewayConfig {
    if (-not (Test-ServiceRunning 'gateway')) { return }   # no container: compose creates with current configuration
    $hash = Get-GatewayConfHash
    $file = Join-Path $DatacubeHome 'gateway-conf.sha'
    $old = if (Test-Path -LiteralPath $file) { (Get-Content -Raw -LiteralPath $file).Trim() } else { '' }
    if ($old -eq $hash) { return }
    Say 'Configuração do gateway mudou: validando (nginx -t) e recarregando...'
    Assert-GatewayConfigValid
    # If the file mounted on the container is not the one on the disk (old mount), it recreates instead of reloading.
    $mounted = ([string](@(Invoke-ComposeQuiet exec -T gateway sha256sum /etc/nginx/nginx.conf) | Select-Object -First 1)).Trim().Split(' ')[0]
    $disk = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $RepoDir 'distribution\compose\config\nginx.conf')).Hash.ToLowerInvariant()
    if ($mounted -and $mounted -ne $disk) {
        Say '  o arquivo montado difere do disco: recriando só o gateway (configuração já validada).'
        Invoke-Compose up -d --no-deps --force-recreate --wait --wait-timeout 60 gateway
        if ($script:ComposeExit -ne 0) { Fail 'o gateway não voltou saudável (veja "datacube logs gateway").' }
    } else {
        Invoke-Compose exec -T gateway nginx -s reload
        if ($script:ComposeExit -ne 0) { Fail 'o nginx não recarregou a configuração (veja "datacube logs gateway").' }
    }
    $null = Invoke-ComposeQuiet exec -T gateway wget -q -O /dev/null http://127.0.0.1:8080/gateway-health
    if ($script:ComposeExit -ne 0) { Fail 'o gateway não respondeu à saúde depois de recarregar (veja "datacube logs gateway").' }
    Write-TextFile $file ($hash + "`n")
}

function Invoke-Up([string[]]$UpArgs = $null, [switch]$HoldingLock) {
    if ($null -eq $UpArgs) { $UpArgs = @($Rest) }
    $force = $false
    foreach ($arg in $UpArgs) {
        if ($arg -eq '--force') { $force = $true } else { Fail "opção desconhecida para up: $arg" }
    }
    if (-not (Invoke-Doctor)) {
        if ($script:Hard -gt 0 -or -not $force) { exit 1 }
        Say 'Seguindo com --force: o risco de falta de memória ou disco é seu.'
    }
    New-Item -ItemType Directory -Force -Path $DatacubeHome | Out-Null
    Write-GateLeftoverWarning
    # A backup or an up at a time in this folder: the backup to the API and the up it rises. The lock is released at the end of the process (see Enter-OperationLock).
    if (-not $HoldingLock) { Enter-OperationLock 'up' }
    $upTimer = [System.Diagnostics.Stopwatch]::StartNew()
    Set-DatacubeEnvironment
    Assert-AppsCanDisable
    Initialize-Secrets
    Write-InstallationInfo

    if ($script:DevModeOn -and (Test-DevImagesCurrent)) {
        # Dev mode with the same dependencies: the code comes from checkout; API and dispatcher are not rebuilt.
        Say "Modo dev ($($env:DATACUBE_DEV_COMMIT)): código ligado aos contêineres; construindo só gateway, identidade, porteiros e renderer de dashboards..."
        $null = Invoke-ComposeQuiet build --quiet gateway idp egress egress-notifications egress-git dashboard-renderer
        if ($script:ComposeExit -ne 0) { Fail 'falha ao construir as imagens do gateway, da identidade ou dos porteiros.' }
    } elseif ($script:ReleaseMode) {
        Write-Progress-Mark 'step download'
        Say "Baixando o Datacube $(Get-ReleaseVersion) (na primeira vez é a parte mais longa; o que já baixou fica)..."
        Install-ReleaseImages
    } else {
        Say 'Construindo as imagens da API e do porteiro (rápido quando nada mudou)...'
        if ($script:ExternalSourcesOn) {
            # The override builds datacube-dispatcher-database:local over datacube-dispatcher:local: the base leaves first without the override.
            $null = Invoke-Docker compose --project-name $Project -f $ComposeFile build --quiet dispatcher
            if ($script:DockerExit -ne 0) { Fail 'falha ao construir a imagem base do dispatcher.' }
        }
        $null = Invoke-ComposeQuiet build --quiet api dispatcher gateway idp egress egress-notifications egress-git dashboard-renderer
        if ($script:ComposeExit -ne 0) { Fail 'falha ao construir a imagem da API (rode "docker compose build api" para ver o motivo).' }
    }
    # Dev mode: the screen is built on the computer (and the basemap copied from the gateway image) and is in a folder connected to the gateway.
    if ($script:DevModeOn) { Invoke-Etapa 'tela' { Initialize-DevTela } }
    $id = Invoke-Docker image inspect datacube-api:local --format '{{.Id}}'
    $env:DATACUBE_API_IMAGE_ID = ([string]($id | Select-Object -First 1)).Trim()

    # Order: PostgreSQL first; bootstrap creates the Polaris role and database; realm Polaris is prepared once; only then do the other services
    # go up (Polaris does not start without database and without realm); finally the catalog and the publisher's credentials.
    Write-Progress-Mark 'step database'
    Say 'Subindo o PostgreSQL (na primeira vez baixa as imagens)...'
    Invoke-Compose up -d --wait --wait-timeout 300 postgres
    if ($script:ComposeExit -ne 0) { Fail 'o PostgreSQL não ficou saudável (veja "datacube logs postgres").' }
    Say 'Aplicando as migrations, habilitando o login da aplicação e preparando o banco do Polaris...'
    Invoke-Compose run --rm -T bootstrap
    if ($script:ComposeExit -ne 0) { Fail 'o bootstrap falhou (veja a mensagem acima).' }
    Invoke-Compose run --rm -T --no-deps runtime-init
    if ($script:ComposeExit -ne 0) { Fail 'não foi possível preparar o runtime do worker' }
    Invoke-Compose run --rm -T --no-deps runtime-register
    if ($script:ComposeExit -ne 0) { Fail 'não foi possível registrar o motor e pool compactos' }
    # Images pinned by digest: only download when there are no local ones.
    $pyRef = 'python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49'
    $null = Invoke-Docker image inspect $pyRef
    if ($script:DockerExit -ne 0) { $null = Invoke-Docker pull $pyRef }
    if ($script:DockerExit -ne 0) { Fail 'não foi possível obter o runtime Python fixado' }
    # DAT-110: Runtime node-22 of Functions in TypeScript. Without it only these Functions fail; the rest of the installation follows.
    $nodeRef = 'node@sha256:48e4b67d85f87bd551df43704e24d252f56cc5f8e9718841aace50f19948f0f9'
    $null = Invoke-Docker image inspect $nodeRef
    if ($script:DockerExit -ne 0) { $null = Invoke-Docker pull $nodeRef }
    if ($script:DockerExit -ne 0) { Say 'Aviso: não consegui baixar o runtime node-22 (Functions em TypeScript ficam indisponíveis até o próximo datacube up).' }
    Write-Progress-Mark 'step catalog'
    Say 'Preparando o realm do Polaris (só na primeira vez)...'
    Invoke-Compose run --rm -T polaris-bootstrap
    if ($script:ComposeExit -ne 0) { Fail 'o preparo do realm do Polaris falhou (veja a mensagem acima).' }
    # Releases the publication of the old gateway before egress, without starting its api/egress dependencies.
    $gatewayIds = @(Invoke-ComposeQuiet ps -q gateway) | Where-Object { $_ }
    if ($script:ComposeExit -ne 0) { Fail 'não foi possível conferir o gateway existente; o porteiro não foi iniciado.' }
    if ($gatewayIds) {
        Assert-GatewayConfigValid
        Say 'Atualizando o gateway existente antes de transferir a porta ao porteiro...'
        Invoke-Compose up -d --no-deps gateway
        if ($script:ComposeExit -ne 0) { Fail 'o gateway antigo não foi atualizado; o porteiro não foi iniciado.' }
    }
    Write-Progress-Mark 'step services'
    Say 'Subindo os demais serviços (na primeira vez baixa as imagens do Polaris e do SeaweedFS)...'
    Invoke-ComposeUpAll
    if ($script:ComposeExit -ne 0) { Fail 'os serviços não ficaram saudáveis (veja "datacube status" e "datacube logs").' }
    Sync-GatewayConfig
    Say 'Preparando o catálogo do Polaris e a credencial do publicador de snapshots...'
    Invoke-Compose run --rm -T storage-init
    if ($script:ComposeExit -ne 0) { Fail 'o storage-init falhou (veja a mensagem acima).' }

    Write-Progress-Mark 'step ready'
    Say 'Aguardando a API ficar pronta (banco e migrations)...'
    $waitSeconds = if ($env:DATACUBE_READY_TIMEOUT) { [int]$env:DATACUBE_READY_TIMEOUT } else { 90 }
    $ready = $false
    for ($i = 0; $i -lt [math]::Max(1, [math]::Floor($waitSeconds / 2)); $i++) {
        if (Test-ApiReady) { $ready = $true; break }
        Start-Sleep -Seconds 2
    }
    if (-not $ready) {
        Invoke-Compose logs --tail 40 api
        Fail "a API não ficou pronta em $waitSeconds segundos."
    }
    if ($script:DevModeOn) { Save-DevApplied }
    Say ''
    Write-Progress-Mark "done $PublicUrl"
    Say ("Up concluído em {0} s." -f [math]::Round($upTimer.Elapsed.TotalSeconds, 1))
    Say "Datacube pronto: $PublicUrl"
    Say "  compute:    reserva de 1 executor pronto no pool da Tess e do Editor SQL (DATACUBE_COMPUTE_MIN_READY, padrão 1; 0 desliga); pool ajustado por admin não é alterado."
    Say "  saúde:     $PublicUrl/healthz e /readyz"
    Say "  instalação: $PublicUrl/v1/installation"
    Say "Os dados ficam em volumes do Docker (${Project}_*). `"down`" os preserva; segredos em $DatacubeHome\secrets."
}

function Invoke-Down {
    Set-DatacubeEnvironment
    Invoke-Compose down --remove-orphans
    if ($script:ComposeExit -ne 0) { exit 1 }
    Say 'Parado. Os dados foram preservados nos volumes do Docker; rode "up" para voltar.'
}

function Invoke-Status {
    Set-DatacubeEnvironment
    Write-GateLeftoverWarning
    Invoke-Compose ps -a
    $ids = @(Invoke-ComposeQuiet ps -q) | Where-Object { $_ }
    if ($ids) {
        Say ''
        & docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.CPUPerc}}' @ids
    }
    Say ''
    if (Test-ApiReady) {
        Say 'API pronta (banco e migrations aplicadas).'
        $js = "fetch('http://127.0.0.1:8080/v1/installation').then(r=>r.ok?r.json():null).then(j=>{const fs=require('fs');if(j){console.log('estado: '+j.state+' | perfil: '+j.profile);for(const c of j.components)console.log('  '+c.name.padEnd(16)+c.health.padEnd(12)+c.version);return}const i=JSON.parse(fs.readFileSync(process.env.DATACUBE_INSTALLATION_FILE,'utf8'));console.log('versão: '+i.version+' | perfil: '+i.profile+' | estado: rode datacube login para ver a saúde de cada componente');for(const m of JSON.parse(fs.readFileSync(process.env.DATACUBE_IMAGES_LOCK_FILE,'utf8')).images)if(!m.transient&&m.service)console.log('  '+m.service.padEnd(16)+m.version)}).catch(()=>process.exit(1))"
        Invoke-Compose exec -T api node -e $js
    } else {
        Say 'API não está pronta.'
        exit 1
    }
}

function Invoke-Logs {
    Set-DatacubeEnvironment
    Invoke-Compose logs --tail 200 @Rest
}

function Invoke-Purge {
    if ($Rest.Count -lt 1 -or $Rest[0] -ne '--yes') {
        Say "purge apaga os contêineres, os volumes de dados (${Project}_*) e os segredos em $DatacubeHome."
        Say 'Isso não tem volta. Rode "purge --yes" para confirmar.'
        exit 2
    }
    if (-not $DatacubeHome -or $DatacubeHome.Length -lt 4) { Fail 'DATACUBE_HOME inválido' }
    # You only touch a folder that's Datacube: you need installation.json or PostgreSQL's secret.
    # Missing or empty folder passes (there are only containers and volumes to remove).
    $secrets = Join-Path $DatacubeHome 'secrets'
    # The folders that CLI itself creates silently (report and ledger-export of the restor, the lock) do not count as user files: a repeated purge, or after a
    # restorre that stopped early, passes.
    if ((Test-Path -LiteralPath $DatacubeHome) -and @(Get-ChildItem -Force -LiteralPath $DatacubeHome | Where-Object { $_.Name -notin 'report', 'ledger-export', 'updates', '.operacao.lock' }).Count -gt 0 `
        -and -not (Test-Path -LiteralPath (Join-Path $DatacubeHome 'installation.json')) `
        -and -not (Test-Path -LiteralPath (Join-Path $secrets 'pg_superuser_password'))) {
        Fail "DATACUBE_HOME ($DatacubeHome) tem arquivos, mas nenhum marcador do Datacube (installation.json ou secrets\pg_superuser_password). Nada foi apagado."
    }
    Set-DatacubeEnvironment
    # The tool profile enters the down model: without it, volumes that only tools use (polaris_state, restore_gate) would remain after the purge.
    Invoke-Compose --profile tools down --volumes --remove-orphans
    # If down fails, secrets remain: without them the volume of data would no longer have to be opened or redone.
    if ($script:ComposeExit -ne 0) {
        Fail "o docker compose down falhou; nada foi apagado (segredos e arquivos continuam em $DatacubeHome). Corrija o Docker e rode de novo."
    }
    # Only the files that CLI itself creates; any other user file stays.
    foreach ($name in 'app_password', 'app_database_url', 'admin_database_url', 'pg_superuser_password', 'cursor_key', 'policy_key', 'polaris_db_password', 'polaris_root_secret', 's3_polaris_access_key', 's3_polaris_secret_key', 's3_gateway_access_key', 's3_gateway_secret_key', 'sts_signing_key', 's3_iam.json', 's3_iam.json.tmp', 'dex_config', 'dex_config.tmp', 'idp_ca', 'idp_server_key', 'idp_server_cert', 'idp_client_key', 'idp_client_cert', 'idp_legacy_users', 'browser_setup_ticket', 'browser_identity_initialized', 'secret_key', 'runtime_signing_key', 'system_password', 'system_database_url', 'f2_initialized', 'platform_env') {
        $f = Join-Path $secrets $name
        if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force }
    }
    Remove-LakebaseSecrets
    foreach ($name in 'installation.json', 'installation.json.tmp', 'gateway-origin.conf', '.operacao.lock') {
        $f = Join-Path $DatacubeHome $name
        if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force }
    }
    # The reconciliation report and the empty folders that the restorate creates in the restored installation folder: without them the same project can be restored
    # again (restore refuses a folder with files). Only empty folder is removed: anything from the user gets.
    $reportFile = Join-Path $DatacubeHome 'report\reconciliation-report.json'
    if (Test-Path -LiteralPath $reportFile) { Remove-Item -LiteralPath $reportFile -Force }
    $statusFile = Join-Path $DatacubeHome 'updates\status.json'
    if (Test-Path -LiteralPath $statusFile) { Remove-Item -LiteralPath $statusFile -Force }
    foreach ($name in 'report', 'ledger-export', 'updates') {
        $dir = Join-Path $DatacubeHome $name
        if ((Test-Path -LiteralPath $dir) -and @(Get-ChildItem -Force -LiteralPath $dir).Count -eq 0) { Remove-Item -LiteralPath $dir }
    }
    if ((Test-Path -LiteralPath $secrets) -and @(Get-ChildItem -Force -LiteralPath $secrets).Count -eq 0) { Remove-Item -LiteralPath $secrets }
    if ((Test-Path -LiteralPath $DatacubeHome) -and @(Get-ChildItem -Force -LiteralPath $DatacubeHome).Count -eq 0) { Remove-Item -LiteralPath $DatacubeHome }
    if (Test-Path -LiteralPath $secrets) { Say "Aviso: restaram arquivos que não são do Datacube em $secrets; não foram apagados." }
    $null = Invoke-Docker volume inspect $env:DATACUBE_LEDGER_VOLUME
    if ($script:DockerExit -eq 0) { Say "O volume do ledger de exclusão ($($env:DATACUBE_LEDGER_VOLUME)) foi MANTIDO de propósito: sem ele um restore de backup antigo traria de volta o que foi excluído. Para apagá-lo: docker volume rm $($env:DATACUBE_LEDGER_VOLUME)" }
    Say 'Instalação removida.'
}

function Show-Usage {
    Say 'uso: datacube <doctor | up [--force] | dev on|off|status|atualizar|vigiar | down | status | logs [-f] [serviço] | purge --yes | backup | restore <backup> | ledger-export>'
    Say '  doctor   verifica este computador (RAM, teto da VM do Docker/WSL, disco, porta, Compose)'
    Say '  up       doctor + segredos + imagens + serviços + migrations + catálogo Iceberg; imprime a URL'
    Say '  down     para e remove os contêineres; os dados (volumes) ficam'
    Say '  dev      on | off | status: modo dev, o código deste checkout é ligado aos contêineres (sem montar imagem a cada mudança); atualizar aplica só o que mudou desde o último commit aplicado; vigiar [iniciar|parar] faz isso sozinho quando o origin/main avança'
    Say '  gate f1  portão da F1: --lite (roteiro de uns 15 minutos) ou --suite (suíte completa) contra a instalação que está no ar'
    Say '  status   estado, saúde e memória dos serviços'
    Say '  logs     registros dos serviços'
    Say '  purge    apaga TUDO (contêineres, volumes de dados e segredos); exige --yes. O volume do ledger de exclusão fica'
    Say '  backup   para a escrita, copia a frio e verifica; gera o pacote de dados e, À PARTE, o arquivo de chaves'
    Say '  restore  restaura num projeto isolado, com o tráfego fechado até reaplicar o ledger e reconciliar'
    Say '  ledger-export [--out ARQUIVO]  exporta o ledger de exclusão para o volume fora do backup; --out guarda também uma cópia fora do Docker'
}

. (Join-Path $ScriptDir 'backup.ps1')
. (Join-Path $ScriptDir 'restore.ps1')
. (Join-Path $ScriptDir 'f2.ps1')
. (Join-Path $ScriptDir 'browser.ps1')
. (Join-Path $ScriptDir 'atualizar.ps1')
. (Join-Path $ScriptDir 'compute-env.ps1')

# DATACUBE_COMPOSE_EXTRA and DATACUBE_GATE_CLI have closed list (gate.ps1): value outside of it is refused before any command.
Test-GateEnvironment

switch ($Command) {
    'setup' { try { Invoke-Up; Open-BrowserSetup } finally { Exit-OperationLock } }
    'launch' { try { if (-not (Test-BrowserInstallationRunning)) { Invoke-Up }; Open-BrowserSetup } finally { Exit-OperationLock } }
    'admin' { Invoke-Admin }
    'policy' { Invoke-Policy }
    'gate' { Invoke-Gate }
    'doctor' { if (Invoke-Doctor) { exit 0 } else { exit 1 } }
    'up' { try { Invoke-Up } finally { Exit-OperationLock } }
    'dev' { try { Invoke-Dev } finally { Exit-OperationLock } }
    'down' { Invoke-Down }
    'status' { Invoke-Status }
    'logs' { Invoke-Logs }
    'purge' { Invoke-Purge }
    'backup' { Invoke-Backup }
    'restore' { Invoke-Restore }
    'ledger-export' { Invoke-LedgerExport }
    { $_ -in 'help', '-h', '--help' } { Show-Usage }
    default { Show-Usage; exit 64 }
}
