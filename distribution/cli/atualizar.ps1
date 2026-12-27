# Quick update of dev mode: `datacube dev atualizar` only applies what changed between the last commit applied and the HEAD checkout, and
# `datacube dev vigiar` does this alone when origin/main advances. Dot-sourced by datacube.ps1 (only defines functions).
# The applied state is in $DATACUBE_HOME\dev-aplicado.json (complete commit, dependencies hash, screen tree).

function Get-DevAppliedFile { return (Join-Path $DatacubeHome 'dev-aplicado.json') }
function Read-DevApplied {
    $f = Get-DevAppliedFile
    if (-not (Test-Path -LiteralPath $f)) { return $null }
    try { return (Get-Content -Raw -Encoding UTF8 -LiteralPath $f | ConvertFrom-Json) } catch { return $null }
}
function Save-DevApplied {
    $head = ([string](& git -C $RepoDir rev-parse HEAD 2>$null | Select-Object -First 1)).Trim()
    $tree = Get-DevTelaMarca
    $obj = [ordered]@{ commit = $head; deps = $env:DATACUBE_DEV_DEPS; tela = $tree; computeOptions = $script:ComputeOptions; em = [DateTime]::UtcNow.ToString('o') }
    Write-TextFile (Get-DevAppliedFile) ((($obj | ConvertTo-Json) -replace "`r`n", "`n") + "`n")
}

# Run a block and show him how much he took.
function Invoke-Etapa([string]$Nome, [scriptblock]$Corpo) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    & $Corpo
    Say ("  [etapa] {0}: {1} s" -f $Nome, ([math]::Round($sw.Elapsed.TotalSeconds, 1).ToString('0.0', [System.Globalization.CultureInfo]::InvariantCulture)))
}

# Screen: build on computer (cli\tela.mjs) for $DATACUBE_HOME\tela, which dev.yaml connects to gateway; /maps/ comes from the gateway image (basemap).
# Published screen tag: frontend tree + tela.mjs blob. Change the front or what the build publishes (public/ folder) redoes the screen.
function Get-DevTelaMarca {
    $tree = ([string](& git -C $RepoDir rev-parse 'HEAD:frontend' 2>$null | Select-Object -First 1)).Trim()
    $buildScript = ([string](& git -C $RepoDir rev-parse 'HEAD:distribution/cli/tela.mjs' 2>$null | Select-Object -First 1)).Trim()
    return "$tree+$buildScript"
}
# Is the screen published outdated? (mark different or without index.html). It only costs two rev-parse.
function Test-DevTelaPendente {
    $tela = Join-Path $DatacubeHome 'tela'
    $marker = Join-Path $tela '.arvore'
    $current = if (Test-Path -LiteralPath $marker) { (Get-Content -Raw -Encoding UTF8 -LiteralPath $marker).Trim() } else { '' }
    return ($current -ne (Get-DevTelaMarca)) -or -not (Test-Path -LiteralPath (Join-Path $tela 'index.html'))
}
function Initialize-DevTela([switch]$Forcar) {
    $tela = Join-Path $DatacubeHome 'tela'
    $marker = Join-Path $tela '.arvore'
    $tree = Get-DevTelaMarca
    if ($Forcar -or (Test-DevTelaPendente)) {
        if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'modo dev: precisa do Node no computador para construir a tela.' }
        Say 'Construindo a tela no computador...'
        $telaScript = if ($env:DATACUBE_TELA_SCRIPT) { $env:DATACUBE_TELA_SCRIPT } else { Join-Path $ScriptDir 'tela.mjs' }
        & node $telaScript $RepoDir $DatacubeHome
        if ($LASTEXITCODE -ne 0) { Fail 'a tela não foi construída (veja a mensagem acima); a versão anterior continua publicada.' }
        Write-TextFile $marker $tree
    }
    # /maps/ (basemap): copied from the gateway image once per image; nginx serves the entire folder.
    $imageId = ([string](Invoke-Docker image inspect datacube-gateway:local --format '{{.Id}}' | Select-Object -First 1)).Trim()
    $mapsMarker = Join-Path $tela '.maps-imagem'
    $mapsCurrent = if (Test-Path -LiteralPath $mapsMarker) { (Get-Content -Raw -Encoding UTF8 -LiteralPath $mapsMarker).Trim() } else { '' }
    if ($imageId -and ($mapsCurrent -ne $imageId -or -not (Test-Path -LiteralPath (Join-Path $tela 'maps')))) {
        Say 'Copiando o basemap (/maps/) da imagem do gateway para a pasta da tela...'
        $cid = ([string](Invoke-Docker create datacube-gateway:local | Select-Object -First 1)).Trim()
        if (-not $cid) { Fail 'não consegui criar o contêiner temporário para copiar o basemap.' }
        try {
            Remove-Item -LiteralPath (Join-Path $tela 'maps') -Recurse -Force -ErrorAction SilentlyContinue
            New-Item -ItemType Directory -Force -Path (Join-Path $tela 'maps') | Out-Null
            $null = Invoke-Docker cp "${cid}:/usr/share/nginx/html/maps/." (Join-Path $tela 'maps')
            if ($script:DockerExit -ne 0) { Fail 'não consegui copiar o basemap da imagem do gateway.' }
        } finally { $null = Invoke-Docker rm -f $cid }
        Write-TextFile $mapsMarker $imageId
    }
}

function Wait-ApiReady([int]$Seconds = 90) {
    for ($i = 0; $i -lt [math]::Max(1, [math]::Floor($Seconds / 2)); $i++) {
        if (Test-ApiReady) { return $true }
        Start-Sleep -Seconds 2
    }
    return $false
}

# Sorts the changed files. Returns an object with the full `up` (or $null) motive and what to do.
function Get-DevPlan([string[]]$Files) {
    $full = @('^distribution/compose/', '(^|/)[^/]*Dockerfile$', '^connectors/', '^workers/dashboard-renderer/', '^distribution/config/', '^distribution/maps/', '^distribution/gateway', '^frontend/public/maps/', '^platform/installation/src/(apps-origin|idp-configuration|idp-file-prepare|public-origin)\.ts$')
    $skip = @('^distribution/cli/', '^distribution/test/', '^distribution/README', '^docs/', '\.md$', '^\.github/')
    $plan = [ordered]@{ FullReason = $null; Migration = $false; Gateway = $false; Runtimes = $false; Server = $false; Proxy = $false; Front = $false }
    # The socket-proxy reads the adapters and checks the GB of runtime volumes when starting (minutes): it is only recreated when what it loads has changed
    # (proxy-main, docker-proxy, docker-policy, compact, profiles, runtime-stamps, canonical.ts and adapters).
    $proxyCode = '^(workers/dispatcher/src/(proxy-main|docker-proxy|docker-policy|compact|profiles|runtime-stamps).ts|platform/contracts-ts/src/canonical.ts|adapters/)'
    foreach ($f in $Files) {
        if ($f -match $proxyCode) { $plan.Proxy = $true }
        # DAT-188: Only nginx.conf changed in the compose = reload the nginx from the gateway (validated), without the complete up.
        if ($f -eq 'distribution/compose/config/nginx.conf') { $plan.Gateway = $true; continue }
        $hit = $full | Where-Object { $f -match $_ } | Select-Object -First 1
        if ($hit -and -not $plan.FullReason) { $plan.FullReason = "mudou $f (compose, Dockerfile, conector, configuração ou basemap)"; continue }
        if ($full | Where-Object { $f -match $_ }) { continue }
        if ($skip | Where-Object { $f -match $_ }) { continue }
        if ($f -match '^platform/db/migrations/') { $plan.Migration = $true; $plan.Server = $true; continue }
        if ($f -match '^(adapters/|workers/python/|workers/dispatcher/src/(runtime-init|runtime-register|profiles))') { $plan.Runtimes = $true; $plan.Server = $true; continue }
        if ($f -match '^(platform|workers)/') { $plan.Server = $true; continue }
        if ($f -match '^frontend/') { $plan.Front = $true; continue }
        $plan.Server = $true   # unknown path: conservative, recreates api and dispatcher
    }
    return [pscustomobject]$plan
}

# Automatic backup before migration (fast update or complete up). Stay in a own folder, separate from hand-made backups, and only the
# last one is saved: the previous one is deleted after the new one ends valid, so as not to load the disk.
function Get-DevBackupDirs {
    return [pscustomobject]@{ Backup = (Join-Path $DatacubeHome 'backups-atualizar'); Keys = (Join-Path $DatacubeHome 'backup-keys-atualizar') }
}
function Invoke-DevBackupAntesDaMigration {
    $dirs = Get-DevBackupDirs
    Exit-OperationLock
    $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $ScriptDir 'datacube.ps1') backup --dir $dirs.Backup --keys-dir $dirs.Keys 2>&1
    $code = $LASTEXITCODE
    $out | ForEach-Object { Say "    $_" }
    Enter-OperationLock 'dev-atualizar'
    # Code 3 = valid package, only reconnect failed; it is redone ahead (migrations or up complete).
    if ($code -ne 0 -and $code -ne 3) { Fail "o backup antes da migration falhou (código $code); nada foi alterado." }
    Remove-DevBackupsAntigos $dirs
}
# Only keep the latest auto backup (bk-* package and the key file of the same id). ids start with UTC date, so the name order is the time order.
function Remove-DevBackupsAntigos($Dirs) {
    $pacotes = @(Get-ChildItem -LiteralPath $Dirs.Backup -Directory -Filter 'bk-*' -ErrorAction SilentlyContinue | Sort-Object Name)
    if ($pacotes.Count -le 1) { return }
    $ultimo = $pacotes[-1].Name
    foreach ($p in $pacotes[0..($pacotes.Count - 2)]) {
        Remove-Item -LiteralPath $p.FullName -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath (Join-Path $Dirs.Keys "$($p.Name).keys.tar") -Force -ErrorAction SilentlyContinue
    }
    Say "    Backups automáticos antigos apagados; fica só o $ultimo."
}
# The complete up needs backup before when there is already data (installation with PostgreSQL created) and migrations can change:
# without registration of the applied commit you can not know, so do; with registration, only if some migration changed until HEAD.
function Test-DevBackupNecessario($Applied, [string]$Head) {
    if (-not ((Test-Path -LiteralPath (Join-Path $DatacubeHome 'installation.json')) -and (Test-Path -LiteralPath (Join-Path $DatacubeHome 'secrets\pg_superuser_password')))) { return $false }
    $pg = @(Invoke-ComposeQuiet ps -a -q postgres) | Where-Object { $_ }
    if ($script:ComposeExit -ne 0 -or -not $pg) { return $false }
    if ($null -eq $Applied -or -not $Applied.commit) { return $true }
    $null = & git -C $RepoDir cat-file -e "$($Applied.commit)^{commit}" 2>$null
    if ($LASTEXITCODE -ne 0) { return $true }
    # @() on the outside: with a migration only, Where-Object returns a string and .Count breaks in StrictMode.
    $mig = @(@(& git -C $RepoDir diff --name-only $Applied.commit $Head -- 'platform/db/migrations') | Where-Object { $_ })
    return ($mig.Count -gt 0)
}

function Invoke-DevAtualizar {
    $total = [System.Diagnostics.Stopwatch]::StartNew()
    New-Item -ItemType Directory -Force -Path $DatacubeHome | Out-Null
    Enter-OperationLock 'dev-atualizar'
    Set-DatacubeEnvironment
    if (-not $script:DevModeOn) { Fail 'a atualização rápida exige o modo dev ligado (rode "datacube dev on" e um "up --force").' }
    $head = ([string](& git -C $RepoDir rev-parse HEAD | Select-Object -First 1)).Trim()
    $applied = Read-DevApplied
    $fullReason = $null
    if ($null -eq $applied -or -not $applied.commit) { $fullReason = 'não há registro do último commit aplicado' }
    else {
        $null = & git -C $RepoDir cat-file -e "$($applied.commit)^{commit}" 2>$null
        if ($LASTEXITCODE -ne 0) { $fullReason = "o commit aplicado ($($applied.commit.Substring(0, 12))) não existe neste checkout" }
        elseif ($applied.deps -ne $env:DATACUBE_DEV_DEPS) { $fullReason = 'as dependências mudaram (hash DATACUBE_DEV_DEPS)' }
        else {
            $previousCompute = if ($applied.PSObject.Properties['computeOptions']) { [string]$applied.computeOptions } else { 'off' }
            if ($previousCompute -ne $script:ComputeOptions) { $fullReason = 'mudou a configuração persistente de Apps (compute.env)' }
        }
    }
    if (-not $fullReason -and -not (Test-ServiceRunning 'api')) { $fullReason = 'a instalação não está no ar' }
    $files = @()
    if (-not $fullReason) {
        $files = @(@(& git -C $RepoDir diff --name-only $applied.commit $head) | Where-Object { $_ })
        $plan = Get-DevPlan $files
        if ($plan.FullReason) { $fullReason = $plan.FullReason }
    }
    if ($fullReason) {
        Say "Atualização rápida não serve: $fullReason. Fazendo o up completo."
        # The complete up also runs migrations (bootstrap): with existing data, backup comes before, as in fast update.
        if (Test-DevBackupNecessario $applied $head) {
            Invoke-Etapa 'backup (antes do up completo)' {
                if (-not (Test-ServiceRunning 'postgres')) {
                    Invoke-Compose up -d --wait --wait-timeout 300 postgres
                    if ($script:ComposeExit -ne 0) { Fail 'o PostgreSQL não ficou saudável para o backup; nada foi alterado.' }
                }
                Invoke-DevBackupAntesDaMigration
            }
        }
        Invoke-Up -UpArgs @('--force') -HoldingLock
        Say ("Atualização concluída (up completo) em {0} s." -f [math]::Round($total.Elapsed.TotalSeconds, 1))
        return
    }
    $resumo = @(); if ($plan.Migration) { $resumo += 'migration' }; if ($plan.Gateway) { $resumo += 'gateway' }; if ($plan.Runtimes) { $resumo += 'runtimes' }; if ($plan.Server) { $resumo += 'servidor' }; if ($plan.Front) { $resumo += 'tela' }
    $resumoTxt = if ($resumo.Count) { $resumo -join ', ' } else { 'nada que exija ação' }
    Say ("Atualização rápida {0} -> {1}: {2} arquivo(s) alterado(s); {3}." -f $applied.commit.Substring(0, 12), $head.Substring(0, 12), $files.Count, $resumoTxt)
    Initialize-LakebaseSecrets # idempotent: guarantees the secret of PITR (lakebase_pitr_password) before recreating the Datacube Database
    if (-not (Initialize-LakebaseServices)) { Fail 'o Datacube Database gerenciado não ficou saudável; atualização não foi concluída.' }

    if ($plan.Migration) {
        Invoke-Etapa 'backup (migration nova)' { Invoke-DevBackupAntesDaMigration }
        Invoke-Etapa 'migrations (bootstrap)' {
            Invoke-Compose up -d --wait --wait-timeout 300 postgres
            if ($script:ComposeExit -ne 0) { Fail 'o PostgreSQL não ficou saudável.' }
            Invoke-Compose run --rm -T bootstrap
            if ($script:ComposeExit -ne 0) { Fail 'o bootstrap (migrations) falhou.' }
        }
    }
    if ($plan.Runtimes) {
        Invoke-Etapa 'runtime-init e runtime-register' {
            Invoke-Compose run --rm -T --no-deps runtime-init
            if ($script:ComposeExit -ne 0) { Fail 'não foi possível preparar o runtime do worker.' }
            Invoke-Compose run --rm -T --no-deps runtime-register
            if ($script:ComposeExit -ne 0) { Fail 'não foi possível registrar o motor e pool compactos.' }
        }
    }
    # DAT-179 T7: with $DATACUBE_HOME\.env present, the runtime-register also runs without changing runtime, for the .env to reach the vault and registration.
    # DAT-179: runtime-register also grants the installation administrator to the old installations (track proof), so it runs every server change.
    if (-not $plan.Runtimes -and ($plan.Server -or (Test-Path -LiteralPath (Join-Path $DatacubeHome '.env')))) {
        Invoke-Etapa 'configuração da plataforma e administrador da instalação' {
            Invoke-Compose run --rm -T --no-deps runtime-register
            if ($script:ComposeExit -ne 0) { Fail 'não foi possível aplicar a configuração da plataforma (.env) e o administrador da instalação.' }
        }
    }
    if ($plan.Server) {
        Invoke-Etapa 'recriar api, despachante e (se o código dele mudou) socket-proxy' {
            # Proxy first (has moved) and only then API and dispatcher together: one does not wait for the other to stop and climb.
            if ($plan.Proxy) {
                Invoke-Compose up -d --no-deps socket-proxy
                if ($script:ComposeExit -ne 0) { Fail 'o socket-proxy não subiu (veja "datacube logs socket-proxy").' }
                if (-not (Wait-SocketProxyHealthy)) { Fail 'o socket-proxy não ficou saudável no prazo.' }
            }
            Invoke-Compose up -d --no-deps --wait --wait-timeout 300 api dispatcher
            if ($script:ComposeExit -ne 0) { Fail 'a API ou o despachante não subiram (veja "datacube logs api" e "datacube logs dispatcher").' }
            if (Test-AnyServiceCreated) { Fail 'algum serviço ficou em Created.' }
        }
        Invoke-Etapa 'espera da API (readyz)' {
            if (-not (Wait-ApiReady 90)) { Invoke-Compose logs --tail 40 api; Fail 'a API não ficou pronta em 90 segundos.' }
        }
    }
    if ($plan.Gateway) {
        Invoke-Etapa 'gateway (nginx -t e reload)' { Sync-GatewayConfig }
    }
    # Always check the screen mark: change only in tela.mjs (distribution/cli/ is skipped in the plane) also needs to redo the screen.
    if ($plan.Front -or (Test-DevTelaPendente)) {
        Invoke-Etapa 'tela (build no computador e publicação)' { Initialize-DevTela }
    }
    Save-DevApplied
    Say ("Atualização concluída em {0} s (commit {1})." -f [math]::Round($total.Elapsed.TotalSeconds, 1), $head.Substring(0, 12))
}

# -------------------------------------------------------------------------------------------------------------- Watchman:
# Every 60 seconds he looks at the checkout origin/main and, if advanced, applies the quick update.
# --------------------------------------------------------------------------------------------------------------
function Get-VigiaPidFile { return (Join-Path $DatacubeHome 'vigia.pid') }
function Get-VigiaProcess {
    $f = Get-VigiaPidFile
    if (-not (Test-Path -LiteralPath $f)) { return $null }
    $p = 0
    if (-not [int]::TryParse((Get-Content -Raw -LiteralPath $f).Trim(), [ref]$p)) { return $null }
    $proc = Get-Process -Id $p -ErrorAction SilentlyContinue
    if (-not $proc) { return $null }
    $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId=$p" -ErrorAction SilentlyContinue).CommandLine
    if ($cmd -and $cmd -match 'vigiar') { return $proc }
    return $null
}
function Test-OperationLockFree {
    $path = Join-Path $DatacubeHome '.operacao.lock'
    if (-not (Test-Path -LiteralPath $path)) { return $true }
    try { $s = New-Object System.IO.FileStream($path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None); $s.Dispose(); return $true } catch { return $false }
}
function Write-VigiaLog([string]$Text) {
    $dir = Join-Path $DatacubeHome 'logs'
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $line = "{0} {1}" -f [DateTime]::Now.ToString('yyyy-MM-dd HH:mm:ss'), $Text
    [System.IO.File]::AppendAllText((Join-Path $dir ('vigia-' + [DateTime]::Now.ToString('yyyyMMdd') + '.log')), $line + "`n", $Utf8NoBom)
}
function Invoke-DevVigiar {
    $sub = if ($Rest.Count -ge 2) { $Rest[1] } else { 'rodar' }
    $pidFile = Get-VigiaPidFile
    switch ($sub) {
        'parar' {
            $proc = Get-VigiaProcess
            if ($proc) { Stop-Process -Id $proc.Id -Force; Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue; Say "Vigia parado (pid $($proc.Id))." }
            else { Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue; Say 'O vigia não estava ligado.' }
        }
        'iniciar' {
            if (Get-VigiaProcess) { Say 'O vigia já está ligado.'; return }
            New-Item -ItemType Directory -Force -Path (Join-Path $DatacubeHome 'logs') | Out-Null
            $args2 = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $ScriptDir 'datacube.ps1'), 'dev', 'vigiar')
            $p = Start-Process -FilePath powershell -ArgumentList $args2 -WindowStyle Hidden -PassThru
            Say "Vigia ligado em segundo plano (pid $($p.Id)); log em $DatacubeHome\logs. Para desligar: datacube dev vigiar parar."
        }
        'rodar' {
            if (-not (Test-Path -LiteralPath (Join-Path $DatacubeHome 'modo-dev'))) { Fail 'o vigia exige o modo dev ligado.' }
            if (Get-VigiaProcess) { Fail 'já existe um vigia ligado nesta pasta (datacube dev vigiar parar).' }
            New-Item -ItemType Directory -Force -Path $DatacubeHome | Out-Null
            Write-TextFile $pidFile ([string]$PID)
            $interval = if ($env:DATACUBE_VIGIA_INTERVALO -and (Test-Number $env:DATACUBE_VIGIA_INTERVALO)) { [int]$env:DATACUBE_VIGIA_INTERVALO } else { 60 }
            Write-VigiaLog "vigia ligado (pid $PID, checkout $RepoDir, intervalo ${interval}s)"
            $lastFail = ''; $lastFailAt = [DateTime]::MinValue; $lastNote = ''
            # DAT-170: an update that failed that commit only repeats with new commit or after 30 min; the warning comes out once, not every cycle.
            try {
                while ($true) {
                    try {
                        $null = & git -C $RepoDir fetch origin main --quiet 2>&1
                        $remote = ([string](& git -C $RepoDir rev-parse origin/main 2>$null | Select-Object -First 1)).Trim()
                        $applied = Read-DevApplied
                        $appliedCommit = if ($applied) { [string]$applied.commit } else { '' }
                        $waiting = ($lastFail -eq $remote) -and (([DateTime]::UtcNow - $lastFailAt).TotalMinutes -lt 30)
                        if ($remote -and $remote -ne $appliedCommit -and $waiting) {
                            if ($lastNote -ne "espera:$remote") { Write-VigiaLog ("a atualização de {0} falhou; espero um commit novo ou 30 min (até {1}) antes de tentar de novo." -f $remote.Substring(0, 12), $lastFailAt.AddMinutes(30).ToLocalTime().ToString('HH:mm')); $lastNote = "espera:$remote" }
                        }
                        elseif ($remote -and $remote -ne $appliedCommit) {
                            $dirty = @(& git -C $RepoDir status --porcelain --untracked-files=no) | Where-Object { $_ }
                            if ($dirty) { if ($lastNote -ne "sujo:$remote") { Write-VigiaLog 'origin/main avançou, mas o checkout tem alterações não commitadas; aguardando.'; $lastNote = "sujo:$remote" } }
                            elseif (-not (Test-OperationLockFree)) { if ($lastNote -ne "trava:$remote") { Write-VigiaLog 'origin/main avançou, mas há outra operação em andamento; aguardando.'; $lastNote = "trava:$remote" } }
                            else {
                                $lastNote = ''
                                $sw = [System.Diagnostics.Stopwatch]::StartNew()
                                Write-VigiaLog "origin/main avançou: $($remote.Substring(0, 12)); aplicando"
                                $headNow = ([string](& git -C $RepoDir rev-parse HEAD | Select-Object -First 1)).Trim()
                                if ($headNow -ne $remote) { $null = & git -C $RepoDir checkout --detach origin/main --quiet 2>&1 }
                                # New CLI process of the checkout itself, to already use the new code.
                                $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $RepoDir 'distribution\cli\datacube.ps1') dev atualizar 2>&1
                                $code = $LASTEXITCODE
                                $out | ForEach-Object { Write-VigiaLog "  $_" }
                                Write-VigiaLog ("atualização terminou com código {0} em {1} s" -f $code, [math]::Round($sw.Elapsed.TotalSeconds, 1))
                                if ($code -ne 0) { $lastFail = $remote; $lastFailAt = [DateTime]::UtcNow }
                            }
                        }
                    } catch { Write-VigiaLog "erro no ciclo do vigia: $($_.Exception.Message)" }
                    Start-Sleep -Seconds $interval
                }
            } finally {
                Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
                Write-VigiaLog 'vigia encerrado'
            }
        }
        default { Fail 'uso: datacube dev vigiar [iniciar | parar]' }
    }
}

function Write-DevStatusExtra {
    $applied = Read-DevApplied
    $head = ([string](& git -C $RepoDir rev-parse HEAD 2>$null | Select-Object -First 1)).Trim()
    $appliedTxt = if ($applied -and $applied.commit) { ([string]$applied.commit).Substring(0, 12) } else { 'nenhum registrado' }
    $headTxt = if ($head) { $head.Substring(0, 12) } else { 'desconhecido' }
    Say "Commit aplicado: $appliedTxt (checkout em $headTxt)."
    $v = Get-VigiaProcess
    if ($v) { Say "Vigia: ligado (pid $($v.Id))." } else { Say 'Vigia: desligado.' }
}
