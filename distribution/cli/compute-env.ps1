# Persistent public computer setting; no secret and no Docker start.
$script:AppsProcessSetting = if ($env:DATACUBE_APPS) { $env:DATACUBE_APPS } else { 'off' }
$script:LakebaseProcessSetting = if ($env:DATACUBE_LAKEBASE) { $env:DATACUBE_LAKEBASE } else { 'off' }
$script:LakebaseProcessPort = $env:DATACUBE_LAKEBASE_PORT
$script:LakebaseManaged = $false
$script:LakebaseRestoreManaged = $false
function Import-ComputeEnvironment {
    $values = @{ DATACUBE_APPS = $script:AppsProcessSetting; DATACUBE_LAKEBASE = $script:LakebaseProcessSetting; DATACUBE_LAKEBASE_PORT = $script:LakebaseProcessPort }
    $file = Join-Path $DatacubeHome 'compute.env'
    $seen = @{}
    if (Test-Path -LiteralPath $file) {
        foreach ($line in (Get-Content -Encoding UTF8 -LiteralPath $file)) {
            $value = $line.Trim()
            if (-not $value -or $value.StartsWith('#')) { continue }
            if ($value -cnotmatch '^(DATACUBE_APPS|DATACUBE_LAKEBASE|DATACUBE_LAKEBASE_PORT)\s*=\s*(\S+)$') { Fail 'compute.env: chave ou formato não permitido; segredos não são aceitos.' }
            $key = $Matches[1]; $setting = $Matches[2]
            if ($seen.ContainsKey($key)) { Fail 'compute.env: opção repetida.' }
            $values[$key] = $setting; $seen[$key] = $true
        }
    }
    $mode = $values.DATACUBE_APPS; $lakebase = $values.DATACUBE_LAKEBASE
    if ($mode -cnotin 'on', 'off') { Fail 'DATACUBE_APPS: use on ou off.' }
    if ($lakebase -cnotin 'on', 'off') { Fail 'DATACUBE_LAKEBASE: use on ou off.' }
    $lakebasePort = if ($values.DATACUBE_LAKEBASE_PORT) { [string]$values.DATACUBE_LAKEBASE_PORT } elseif ($Port -le 65532) { [string]($Port + 3) } else { '5433' }
    if ($lakebasePort -cnotmatch '^[1-9][0-9]{0,4}$' -or [int]$lakebasePort -gt 65535 -or [int]$lakebasePort -eq $Port) { Fail 'DATACUBE_LAKEBASE_PORT: use uma porta diferente da aplicação, de 1 a 65535.' }
    $script:LakebaseManaged = $lakebase -eq 'on' -or $script:LakebaseRestoreManaged -or (Test-Path -LiteralPath (Join-Path $DatacubeHome 'secrets/lakebase_initialized'))
    $lakebaseMemory = [int]$Profile.optionalRuntimes.lakebaseMemoryMiB
    $lakebaseIngress = [int]$Profile.optionalRuntimes.lakebaseIngressMemoryMiB
    $lakebaseArchiver = [int]$Profile.optionalRuntimes.lakebaseArchiverMemoryMiB
    if ($lakebaseMemory -ne 256 -or $lakebaseIngress -ne 64 -or $lakebaseArchiver -ne 128) { Fail 'orçamento compacto de Datacube Database inválido.' }
    $memory = [int]$Profile.optionalRuntimes.appsMemoryMiB
    $count = [int]$Profile.optionalRuntimes.appsMaxRunning
    $cpu = [long]$Profile.optionalRuntimes.appsNanoCpus
    if ($memory -ne 256 -or $count -ne 1 -or $cpu -ne 1000000000) { Fail 'orçamento compacto de Apps inválido.' }
    $env:DATACUBE_APPS = $mode
    $env:DATACUBE_APPS_MEMORY_BYTES = [string]([long]$memory * 1048576)
    $env:DATACUBE_APPS_MAX_RUNNING = [string]$count
    $env:DATACUBE_APPS_NANO_CPUS = [string]$cpu
    $env:DATACUBE_LAKEBASE = $lakebase
    $env:DATACUBE_LAKEBASE_PORT = $lakebasePort
    $env:DATACUBE_LAKEBASE_MANAGED = if ($script:LakebaseManaged) { 'on' } else { 'off' }
    $env:DATACUBE_LAKEBASE_ADMIN_URL_FILE = if ($lakebase -eq 'on') { '/run/secrets/lakebase_admin_url' } else { '' }
    $cdfGb = if ($env:DATACUBE_LAKEBASE_CDF_MAX_SLOT_WAL_GB) { $env:DATACUBE_LAKEBASE_CDF_MAX_SLOT_WAL_GB } else { '1' }
    if ($cdfGb -cnotmatch '^[1-9][0-9]{0,2}$') { Fail 'DATACUBE_LAKEBASE_CDF_MAX_SLOT_WAL_GB inválido: use um inteiro de 1 a 999 (GiB).' }
    $env:DATACUBE_LAKEBASE_CDF_MAX_SLOT_WAL_GB = $cdfGb
    $extra = if ($mode -eq 'on') { $memory * $count } else { 0 }
    if ($script:LakebaseManaged) { $extra += $lakebaseMemory + $lakebaseIngress + $lakebaseArchiver }
    $script:ReqVmMib = [int]$Profile.requirements.vmMemoryMiB + $extra
    $script:ReqRamMib = [int]$Profile.requirements.hostAvailableRamMiB + [int][Math]::Ceiling($extra * 1.25)
    $script:ComfortRamMib = [int]$Profile.requirements.comfortRamMiB + 2 * $extra
    $script:ComputeOptions = if ($mode -eq 'on') { "on/$memory/$cpu/$count" } else { 'off' }
    if ($script:LakebaseManaged) { $script:ComputeOptions += "/lakebase/$lakebase/$lakebaseMemory/$lakebaseIngress/$lakebasePort" }
}

function Write-ComputeConfiguration {
    New-Item -ItemType Directory -Force -Path $DatacubeHome | Out-Null
    $snapshot = [ordered]@{ schema = 1; apps = $env:DATACUBE_APPS; lakebase = $env:DATACUBE_LAKEBASE; lakebaseManaged = [bool]$script:LakebaseManaged }
    Write-TextFile (Join-Path $DatacubeHome 'compute-config.json') (($snapshot | ConvertTo-Json -Compress) + "`n")
}

function Initialize-LakebaseSecrets([switch]$ExistingOnly) {
    if (-not $script:LakebaseManaged) { return }
    $dir = Join-Path $DatacubeHome 'secrets'
    $marker = Join-Path $dir 'lakebase_initialized'
    if ($ExistingOnly -and -not (Test-Path -LiteralPath $marker)) { Fail 'Datacube Database ainda não foi preparado; execute up antes de fazer backup. Nenhum serviço foi parado.' }
    $names = @('lakebase_superuser_password', 'lakebase_admin_password', 'lakebase_admin_url')
    if (Test-Path -LiteralPath $marker) {
        foreach ($name in $names) {
            $path = Join-Path $dir $name
            if (-not (Test-Path -LiteralPath $path) -or (Get-Item -LiteralPath $path).Length -eq 0) { Fail 'segredo Datacube Database ausente; restaure as chaves originais, sem gerar outra identidade.' }
        }
    } else {
        $null = Invoke-Docker volume inspect "${Project}_lakebase_data"
        if ($script:DockerExit -eq 0) { Fail 'volume Datacube Database existente sem marcador de identidade; restaure as chaves originais.' }
        foreach ($name in 'lakebase_superuser_password', 'lakebase_admin_password') {
            if (-not (Test-Path -LiteralPath (Join-Path $dir $name))) { Write-Secret $name (New-RandomHex) }
        }
        $password = [IO.File]::ReadAllText((Join-Path $dir 'lakebase_admin_password')).Trim()
        $url = "postgres://datacube_lakebase:$password@lakebase:5432/postgres"
        if (-not (Test-Path -LiteralPath (Join-Path $dir 'lakebase_admin_url'))) { Write-Secret 'lakebase_admin_url' $url }
        Write-Secret 'lakebase_initialized' '1'
    }
    # Backup base role password (PITR): is not data identity; if missing (previous installation), now generates and bootstrap applies it.
    $pitrFile = Join-Path $dir 'lakebase_pitr_password'
    if (-not (Test-Path -LiteralPath $pitrFile) -or (Get-Item -LiteralPath $pitrFile).Length -eq 0) { Write-Secret 'lakebase_pitr_password' (New-RandomHex) }
    $loaderFile = Join-Path $dir 'lakebase_pitr_loader_password'
    if (-not (Test-Path -LiteralPath $loaderFile) -or (Get-Item -LiteralPath $loaderFile).Length -eq 0) { Write-Secret 'lakebase_pitr_loader_password' (New-RandomHex) }
    $cdfFile = Join-Path $dir 'lakebase_cdf_password'
    if (-not (Test-Path -LiteralPath $cdfFile) -or (Get-Item -LiteralPath $cdfFile).Length -eq 0) { Write-Secret 'lakebase_cdf_password' (New-RandomHex) }
    $password = [IO.File]::ReadAllText((Join-Path $dir 'lakebase_admin_password')).Trim()
    $stored = [IO.File]::ReadAllText((Join-Path $dir 'lakebase_admin_url')).Trim()
    if ($password -cnotmatch '^[a-f0-9]{64}$' -or $stored -cne "postgres://datacube_lakebase:$password@lakebase:5432/postgres") { Fail 'configuração privada Datacube Database divergente; restaure as chaves gerenciadas.' }
}

function Initialize-LakebaseServices {
    if (-not $script:LakebaseManaged) { return $true }
    Assert-LakebasePort
    $null = Invoke-Compose up -d --wait --wait-timeout 300 lakebase
    if ($script:ComposeExit -ne 0) { return $false }
    $null = Invoke-Compose run --rm -T --no-deps lakebase-bootstrap
    if ($script:ComposeExit -ne 0) { return $false }
    $null = Invoke-Compose up -d --no-deps --wait --wait-timeout 60 lakebase-connect
    return ($script:ComposeExit -eq 0)
}

function Assert-LakebasePort {
    if (-not $script:LakebaseManaged) { return }
    $Port = [int]$env:DATACUBE_LAKEBASE_PORT # Local scope used by the probe, without changing the application port.
    $busy = Probe-PortBusy
    if ($busy -eq 'no') { return }
    $ids = @(Invoke-Docker ps -q --filter "label=com.docker.compose.project=$Project" --filter 'label=com.docker.compose.service=lakebase-connect' --filter "publish=$Port") | Where-Object { $_ }
    if ($busy -ne 'yes' -or $script:DockerExit -ne 0 -or -not $ids) { Fail 'porta local Datacube Database ocupada ou não verificável; escolha outra DATACUBE_LAKEBASE_PORT antes de iniciar.' }
}

function Remove-LakebaseSecrets {
    foreach ($name in 'lakebase_superuser_password', 'lakebase_admin_password', 'lakebase_admin_url', 'lakebase_pitr_password', 'lakebase_pitr_loader_password', 'lakebase_cdf_password', 'lakebase_initialized', 'lakebase_globals.sql') {
        $file = Join-Path $DatacubeHome "secrets/$name"
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
    }
    $snapshot = Join-Path $DatacubeHome 'compute-config.json'
    if (Test-Path -LiteralPath $snapshot) { Remove-Item -LiteralPath $snapshot -Force }
}

function Restore-ComputeConfiguration([string]$BackupPath, [string]$TargetHome) {
    $script:AppsProcessSetting = 'off'; $script:LakebaseProcessSetting = 'off'; $script:LakebaseProcessPort = $null; $script:LakebaseRestoreManaged = $false
    $snapshot = @(Invoke-TarIn $BackupPath @('-xOf', 'config.tar', 'compute-config.json'))
    if ($script:TarExit -ne 0) {
        if (Test-Path -LiteralPath (Join-Path $BackupPath 'lakebase-databases.tar')) { Fail 'pacote Datacube Database sem topologia de compute.' }
        return # Previous packages had no computer options.
    }
    $text = ($snapshot -join "`n").Trim()
    if ($text -cnotmatch '^\{"schema":1,"apps":"(on|off)","lakebase":"(on|off)","lakebaseManaged":(true|false)\}$') { Fail 'configuração de compute inválida no backup.' }
    $apps = $Matches[1]; $lakebase = $Matches[2]; $managed = $Matches[3] -eq 'true'
    if ($lakebase -eq 'on' -and -not $managed) { Fail 'backup com topologia Datacube Database incoerente.' }
    if ($managed -ne (Test-Path -LiteralPath (Join-Path $BackupPath 'lakebase-databases.tar'))) { Fail 'componente e topologia Datacube Database divergentes no backup.' }
    $script:AppsProcessSetting = $apps; $script:LakebaseProcessSetting = $lakebase
    if ($TargetHome) {
        New-Item -ItemType Directory -Force -Path $TargetHome | Out-Null
        Write-TextFile (Join-Path $TargetHome 'compute.env') "DATACUBE_APPS=$apps`nDATACUBE_LAKEBASE=$lakebase`n"
    }
    $script:LakebaseRestoreManaged = $managed
}

# Shutting down the host cannot abandon a persistent container still running.
function Assert-AppsCanDisable {
    if ($env:DATACUBE_APPS -eq 'on') { return }
    # apps-host.ts uses the first 32 digits SHA256 of the dispatcher worker.
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes("$Project-compact")) } finally { $sha.Dispose() }
    $worker = 'apps-' + ((($bytes | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 32))
    $apps = @(Invoke-Docker ps -q --filter 'label=datacube.managed=1' --filter "label=datacube.worker=$worker") | Where-Object { $_ }
    if ($script:DockerExit -ne 0) { Fail 'não foi possível conferir os Apps antes da atualização.' }
    if ($apps) { Fail 'pare os Apps desta instalação antes de desligar DATACUBE_APPS; nenhum contêiner foi alterado.' }
}
