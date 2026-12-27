# Disposable and isolated installation of Tess quality assessments (DAT-172).
#   prepare.ps1 -Action up goes up the isolated installation (Project Compose dat172-eval, port 18572) with the complement of F2
#   prepare.ps1 -Action run evals/qualidade/run.mjs wheel in a test container connected to the network of the installation
#   prepare.ps1 -Action down for the isolated installation (dat172-eval-* volumes stay)
# Never calls `datacube up`, `down` or `backup`, and never touches the "datacube" project (8470) or 8480: everything takes --project-name dat172-eval, dat172-eval* volumes and dat172-eval-* images.
# The functions of CLI (datacube.ps1, gate.ps1) are only loaded to reuse the generation of secrets and steps of the gate; all read DATACUBE_PROJECT, DATACUBE_HOME and DATACUBE_PORT,
# which are fixed below. The reconstruction of the datacube-api:local image (made by the preparation of the identity) is turned off: the label :local is 8470.
# Model: DATACUBE_EVAL_MODEL_URL, DATACUBE_EVAL_MODEL and DATACUBE_EVAL_MODEL_KEY (the key only passes as an environment variable; it is never written to file, log or JSON).
param([ValidateSet('up', 'run', 'down')][string]$Action = 'up', [switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
$EvalRepo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$EvalProject = 'dat172-eval'
$EvalRoot = Split-Path (Split-Path (Split-Path $EvalRepo))
$env:DATACUBE_PROJECT = $EvalProject
$env:DATACUBE_PORT = '18572'
$env:DATACUBE_HOME = Join-Path $EvalRoot '.local\dat-172\installation'
$env:DATACUBE_LEDGER_VOLUME = 'dat172-eval-ledger'
$env:DATACUBE_MODEL_CLOUD_HOSTS = if ($env:DATACUBE_EVAL_MODEL_URL) { ([Uri]$env:DATACUBE_EVAL_MODEL_URL).Host } else { '' }
Remove-Item Env:\DATACUBE_COMPOSE_EXTRA -ErrorAction SilentlyContinue
Remove-Item Env:\DATACUBE_DEV_COMMIT -ErrorAction SilentlyContinue
. (Join-Path $EvalRepo 'distribution\cli\datacube.ps1') -Command help *> $null
if ($Project -ne $EvalProject -or $Port -ne 18572) { throw "projeto ou porta inesperados ($Project, $Port): abortando para não tocar em outra instalação" }

# ---insulation ------------------------------------------------------------------------------------------------------------------------------------
# 1) the identity does not rebuild datacube-api:local (a tag shared with 8470);
function Invoke-Docker {
    if ($args.Count -gt 0 -and $args[0] -eq 'build') { $script:DockerExit = 0; return }
    $output = & docker @args 2>$null
    $script:DockerExit = $LASTEXITCODE
    return $output
}
# 2) volumes of the gate with its own prefix;
$GateOverrideNames = @{ GateCode = 'dat172-eval-code'; GateState = 'dat172-eval-state'; GateShared = 'dat172-eval-shared'; GateVault = 'dat172-eval-vault'; GateWorker = 'dat172-eval-worker'; GateLedger = 'dat172-eval-ledger' }
foreach ($key in $GateOverrideNames.Keys) { Set-Variable -Scope Script -Name $key -Value $GateOverrideNames[$key] }
$script:GatePhase = 'f2'; $script:GatePhaseUp = 'F2'; $script:GateExtraServices = @('modelo-sintetico')
# 3) Compose file list: compact + F2 add-on + override of this task (images and own code).
$F2File = Join-Path $DistDir 'compose\gate\f2.yaml'
$EvalOverride = Join-Path $DatacubeHome 'eval-compose.json'
function Get-ComposeFileArgs {
    $idpConfig = Join-Path $DatacubeHome 'secrets\dex_config'
    $env:DATACUBE_IDP_CONFIG_DIGEST = if (Test-Path -LiteralPath $idpConfig) { (Get-FileHash -Algorithm SHA256 -LiteralPath $idpConfig).Hash.ToLowerInvariant() } else { '' }
    $files = @('-f', $ComposeFile, '-f', $F2File)
    if (Test-Path -LiteralPath $EvalOverride) { $files += @('-f', $EvalOverride) }
    return $files
}
function Eval-Compose {
    if ($Project -ne $EvalProject) { throw 'projeto errado' }
    $files = Get-ComposeFileArgs
    & docker compose --project-name $EvalProject @files @args
    $script:ComposeExit = $LASTEXITCODE
    if ($script:ComposeExit -ne 0) { throw "Falha no Compose isolado ($($args -join ' '))" }
}
function Set-EvalEnvironment {
    $env:DATACUBE_GATE_SHARED_VOLUME = $script:GateShared
    $env:DATACUBE_GATE_VAULT_VOLUME = $script:GateVault
    Set-DatacubeEnvironment
    $id = Invoke-Docker image inspect dat172-eval-api:local --format '{{.Id}}'
    $env:DATACUBE_API_IMAGE_ID = if ($script:DockerExit -eq 0 -and $id) { ([string]($id | Select-Object -First 1)).Trim() } else { '' }
}
$EvalImages = @{ 'datacube-api:local' = 'dat172-eval-api:local'; 'datacube-dispatcher:local' = 'dat172-eval-dispatcher:local' }
function Write-EvalOverride {
    if (Test-Path -LiteralPath $EvalOverride) { Remove-Item -LiteralPath $EvalOverride -Force }
    $files = Get-ComposeFileArgs
    $json = (& docker compose --project-name $EvalProject @files --profile tools config --format json) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw 'docker compose config falhou' }
    $config = $json | ConvertFrom-Json
    $services = [ordered]@{}
    foreach ($property in $config.services.PSObject.Properties) {
        $image = [string]$property.Value.image
        if ($EvalImages.ContainsKey($image)) { $services[$property.Name] = [ordered]@{ image = $EvalImages[$image] } }
    }
    # Synthetic model of evaluations (even modelo-sintetico contract, with quote "$CITACOES"; API accepts it as a local destination.
    $script_ = (Join-Path $EvalRepo 'evals\qualidade\modelo-avaliacao.mjs').Replace('\', '/')
    $services['modelo-avaliacao'] = [ordered]@{
        image = 'dat172-eval-api:local'; pull_policy = 'never'; restart = 'no'; user = '1000:1000'
        command = @('node', '/gate/modelo-avaliacao.mjs')
        volumes = @("${script_}:/gate/modelo-avaliacao.mjs:ro")
        networks = @('internal'); mem_limit = '64m'; memswap_limit = '64m'; cpus = 0.25; pids_limit = 32; read_only = $true
        cap_drop = @('ALL'); security_opt = @('no-new-privileges:true')
        healthcheck = [ordered]@{ test = @('CMD', 'node', '-e', "fetch('http://127.0.0.1:8080/__f2/observed').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"); interval = '5s'; timeout = '3s'; retries = 12; start_period = '3s' }
    }
    $services['api'] = [ordered]@{ image = 'dat172-eval-api:local'; environment = [ordered]@{ DATACUBE_MODEL_LOCAL_HOSTS = 'modelo-sintetico:8080,modelo-avaliacao:8080'; DATACUBE_TESS_HISTORY_MODE = [string]$env:DATACUBE_EVAL_HISTORY_MODE
        # DAT-179 T7: Tess model by platform configuration in PROCESSO .env (wins the record). Compose interpolation only: value is never saved in this file.
        DATACUBE_PLATFORM_TESS_MODEL_BASE_URL = '${DATACUBE_PLATFORM_TESS_MODEL_BASE_URL:-}'; DATACUBE_PLATFORM_TESS_MODEL_NAME = '${DATACUBE_PLATFORM_TESS_MODEL_NAME:-}'; DATACUBE_PLATFORM_TESS_MODEL_API_KEY = '${DATACUBE_PLATFORM_TESS_MODEL_API_KEY:-}' }; depends_on = [ordered]@{ 'modelo-avaliacao' = [ordered]@{ condition = 'service_healthy' } } }
    # The PC is loaded during the climb (other facilities, buildings): it gives the Polaris more time to open the first connection with the PostgreSQL.
    foreach ($polarisService in 'polaris-bootstrap', 'polaris') { $services[$polarisService] = [ordered]@{ environment = [ordered]@{ QUARKUS_DATASOURCE_JDBC_ACQUISITION_TIMEOUT = '90S' } } }
    # The API receives the round cloud model by the same path as the product (gateway host list); no key here.
    [IO.File]::WriteAllText($EvalOverride, ([ordered]@{ services = $services } | ConvertTo-Json -Depth 10), $Utf8NoBom)
}
# Test container: same as the gate, but without Docker socket (the evaluation does not need it and it would give access to all the containers on the computer).
function Invoke-EvalContainer([string[]]$Command, [string[]]$ExtraEnv = @(), [string[]]$ExtraVolumes = @(), [switch]$NoNetwork) {
    $script:GateCounter++
    $name = "dat172-eval-run-$PID-$($script:GateCounter)"
    $secretsDir = (Join-Path $DatacubeHome 'secrets')
    $createArgs = @('create', '--name', $name, '--network', $(if ($NoNetwork) { 'none' } else { "${EvalProject}_internal" }), '--user', '0', '--memory', '1500m',
        '-v', "$($script:GateCode):/code", '-v', "$($script:GateState):/state", '-v', "$($script:GateShared):/shared", '-v', "$($script:GateVault):/vault",
        '-v', "${secretsDir}:/secrets:ro", '-v', "${EvalProject}_storage_client:/storage-client:ro", '-v', "${EvalProject}_telemetry:/telemetry:ro", '-w', '/code',
        '-e', 'F1_API=http://gateway:8080', '-e', 'F1_API_INTERNAL=http://api:8080', '-e', 'F1_SECRETS=/secrets', '-e', 'F1_STATE=/state', '-e', 'F1_SHARED=/shared', '-e', 'F1_VAULT=/vault',
        '-e', "F1_ROUND=$($script:GateRound)", '-e', "F1_PROJECT=$EvalProject", '-e', 'F1_DOCKER=0',
        '-e', 'DATACUBE_POLARIS_ENDPOINT=http://polaris:8181', '-e', 'DATACUBE_POLARIS_CREDENTIAL_FILE=/storage-client/publisher.json',
        '-e', 'DATACUBE_STORAGE_ENDPOINT=http://seaweedfs:8333', '-e', 'DATACUBE_STORAGE_READER_ROLE_ARN=arn:aws:iam::000000000000:role/DatacubeReader', '-e', 'DATACUBE_PYDEPS=/opt/pydeps')
    foreach ($entry in $ExtraEnv) { $createArgs += @('-e', $entry) }
    foreach ($entry in $ExtraVolumes) { $createArgs += @('-v', $entry) }
    $createArgs += $script:GateImage
    $createArgs += $Command
    $null = & docker @createArgs
    if ($LASTEXITCODE -ne 0) { return 125 }
    if (-not $NoNetwork) {
        $null = & docker network connect "${EvalProject}_storage" $name
        if ($LASTEXITCODE -ne 0) { $null = & docker rm -f $name 2>$null; return 125 }
    }
    & docker start -a $name | Out-Host
    $code = $LASTEXITCODE
    $null = & docker rm -f $name 2>$null
    return $code
}
$script:GateRound = $(if ($env:EVAL_ROUND) { $env:EVAL_ROUND } else { 'dat172' })

if ($Action -eq 'down') {
    Set-EvalEnvironment
    Eval-Compose --profile tools down --remove-orphans
    Say "Instalação isolada $EvalProject parada (volumes dat172-eval* preservados)."
    return
}

if ($Action -eq 'run') {
    Set-EvalEnvironment
    $null = Invoke-Docker info
    $sha = (& git -C $EvalRepo rev-parse --short=12 HEAD).Trim()
    $dirty = if (& git -C $EvalRepo status --porcelain -- evals/qualidade platform) { 'sim' } else { 'nao' }
    New-Item -ItemType Directory -Force -Path (Join-Path $EvalRepo 'evals\qualidade\resultados') | Out-Null
    # Copy only the code (without redoing npm ci): fast to iterate in cases.
    Copy-GateCode
    $env_ = @("EVAL_COMMIT=$sha", "EVAL_TREE_DIRTY=$dirty", 'EVAL_RESULTS=/results')
    # Template variables: URL and name go by value; the key goes valueless on the command line (Docker reads from the environment of this process).
    foreach ($name in 'DATACUBE_EVAL_MODEL_URL', 'DATACUBE_EVAL_MODEL', 'DATACUBE_EVAL_NOTE', 'EVAL_ONLY', 'EVAL_SEM_CAPACIDADES', 'EVAL_LIMIT', 'EVAL_DEBUG', 'EVAL_PROBE_B', 'EVAL_PROBE_QUEM', 'DATACUBE_EVAL_DECIDER', 'EVAL_VERBOSE', 'EVAL_TETO_USD', 'EVAL_LONG', 'EVAL_LONG_TETO_USD', 'DATACUBE_EVAL_HISTORY_MODE', 'DATACUBE_EVAL_PRICE_IN', 'DATACUBE_EVAL_PRICE_OUT', 'DATACUBE_EVAL_MODEL_FAST', 'DATACUBE_EVAL_FAST_PRICE_IN', 'DATACUBE_EVAL_FAST_PRICE_OUT', 'EVAL_RESERVA_CASO_USD', 'EVAL_TAG') { if (Test-Path "Env:$name") { $env_ += "$name=$((Get-Item "Env:$name").Value)" } }
    if (Test-Path Env:DATACUBE_EVAL_MODEL_KEY) { $env_ += 'DATACUBE_EVAL_MODEL_KEY' }
    $results = (Join-Path $EvalRepo 'evals\qualidade\resultados')
    $code = Invoke-EvalContainer @('node', $(if ($env:EVAL_SCRIPT) { $env:EVAL_SCRIPT } else { 'evals/qualidade/run.mjs' })) $env_ @("${results}:/results")
    exit $code
}

# --- up ----------------------------------------------------------------------------------------------------------------------------
$null = Invoke-Docker info
if ($script:DockerExit -ne 0) { throw 'o Docker não responde' }
New-Item -ItemType Directory -Force -Path $DatacubeHome | Out-Null
foreach ($volume in $script:GateShared, $script:GateVault, $script:GateState, $script:GateCode, $script:GateWorker) { $null = & docker volume create $volume }
Set-EvalEnvironment
Initialize-Secrets
Write-InstallationInfo
# The gate adds to the gateway-origin.conf the Host gateway:8080 (the test container speaks for it).
Set-GateGatewayOrigin
Write-EvalOverride

if (-not $SkipBuild) {
    Say 'Construindo as imagens próprias desta tarefa (dat172-eval-api e dat172-eval-dispatcher) a partir do código da branch...'
    Eval-Compose --profile tools build --quiet api dispatcher
}
Set-EvalEnvironment
Say 'Imagem de teste, runtime Python e código do portão...'
Initialize-GateImage
Initialize-GateRuntime
Copy-GateCode
$code = Invoke-EvalContainer @('node', '-e', "import('./tests/f1/lite/prepare.ts').then(m=>m.prepare())") -NoNetwork
if ($code -ne 0) { throw 'não consegui gerar as chaves de teste' }

Say 'Subindo o PostgreSQL e aplicando as migrations...'
Eval-Compose up -d --wait --wait-timeout 300 postgres
Eval-Compose run --rm -T bootstrap
Eval-Compose run --rm -T --no-deps runtime-init
Eval-Compose run --rm -T --no-deps runtime-register
Eval-Compose run --rm -T polaris-bootstrap
Say 'Subindo os demais serviços...'
Eval-Compose up -d --wait --wait-timeout 300
Eval-Compose run --rm -T storage-init
for ($i = 0; $i -lt 45; $i++) { if (Test-ApiReady) { break }; Start-Sleep -Seconds 2 }
if (-not (Test-ApiReady)) { Eval-Compose logs --tail 40 api; throw 'a API não ficou pronta' }
Say "Instalação isolada $EvalProject pronta (porta $Port)."
