# Installer interface: hidden execution by launcher, private configuration and loopback browser.
function Test-BrowserInstallationRunning {
    try {
        $info = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $DatacubeHome 'installation.json') | ConvertFrom-Json
        $expected = Get-DatacubeVersion
        if ([string]$info.version -ne $expected -or -not (Test-Path -LiteralPath (Join-Path $DatacubeHome 'secrets/browser_identity_initialized'))) { return $false }
        # Changed files are not yet a verifiable installed version.
        if (Get-Command git -ErrorAction SilentlyContinue) {
            $dirty = & git -C $RepoDir status --porcelain --untracked-files=no 2>$null
            if ($LASTEXITCODE -ne 0 -or $dirty) { return $false }
        }
        $ids = @(& docker ps -q --filter "label=com.docker.compose.project=$Project" --filter 'label=com.docker.compose.service=api')
        if ($LASTEXITCODE -ne 0 -or $ids.Count -ne 1) { return $false }
        $running = (& docker inspect $ids[0] 2>$null | ConvertFrom-Json)[0]
        if ($LASTEXITCODE -ne 0 -or $running.Config.Env -notcontains "DATACUBE_VERSION=$expected") { return $false }
        $ready = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/readyz" -TimeoutSec 5
        return $ready.StatusCode -eq 200
    } catch { return $false }
}

function Initialize-BrowserIdentity([switch]$RestoreMode) {
    $dir = Join-Path $DatacubeHome 'secrets'
    Protect-SecretsDirectory $dir
    $configPath = Join-Path $dir 'dex_config'
    $previous = if (Test-Path -LiteralPath $configPath) { Get-Content -Raw -Encoding UTF8 -LiteralPath $configPath | ConvertFrom-Json } else { $null }
    $tlsNames = @('idp_ca','idp_server_key','idp_server_cert','idp_client_key','idp_client_cert')
    $existing = @($tlsNames | Where-Object { Test-Path -LiteralPath (Join-Path $dir $_) })
    $wasBrowser = (Test-Path -LiteralPath (Join-Path $dir 'browser_identity_initialized')) -or ($previous -and ([string]$previous.issuer).EndsWith('/auth/identity'))
    if ($wasBrowser) {
        foreach ($name in @($tlsNames + @('idp_legacy_users','browser_setup_ticket','browser_identity_initialized'))) {
            if (-not (Test-Path -LiteralPath (Join-Path $dir $name) -PathType Leaf)) { Fail 'Browser identity state incomplete. Restore the original keys backup.' }
        }
    }
    if (($existing.Count -gt 0 -and $existing.Count -ne $tlsNames.Count) -or ((Test-Path -LiteralPath (Join-Path $dir 'browser_identity_initialized')) -and $existing.Count -ne $tlsNames.Count)) { Fail 'Identity keys missing. Restore the original keys backup.' }
    if (-not (Initialize-ApiImage)) { Fail 'Could not prepare Datacube identity.' }
    $inputJson = @{port=$Port;publicUrl=$PublicUrl;config=$previous;generateTls=($existing.Count -eq 0)} | ConvertTo-Json -Depth 15 -Compress
    $encoded = $OutputEncoding; $OutputEncoding = $Utf8NoBom
    try { $raw = $inputJson | & docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges --memory 128m --memory-swap 128m --pids-limit 32 datacube-api:local node /app/installation/src/idp-configuration.ts; $code = $LASTEXITCODE }
    finally { $OutputEncoding = $encoded; $inputJson = $null }
    if ($code -ne 0) { Fail 'Identity preparation failed.' }
    $prepared = ($raw -join "`n") | ConvertFrom-Json; $raw = $null
    # Before removing staticPasswords, cold copy checked of banco/chaves signature and previous config.
    if (-not $RestoreMode -and $previous -and $previous.PSObject.Properties['staticPasswords'] -and @($previous.staticPasswords).Count -gt 0) {
        $checkpoint = Join-Path $DatacubeHome 'identity-before-browser'
        Protect-SecretsDirectory $checkpoint
        if (-not (Test-Path -LiteralPath (Join-Path $checkpoint 'complete.json'))) {
            $volume = "${Project}_idp_data"
            $null = Invoke-Docker volume inspect $volume
            if ($script:DockerExit -eq 0) {
                $containers = @(& docker ps -q --filter "label=com.docker.compose.project=$Project" --filter 'label=com.docker.compose.service=idp')
                foreach ($container in $containers) { $null = Invoke-Docker stop $container; if ($script:DockerExit -ne 0) { Fail 'Could not stop identity for checkpoint.' } }
                $null = Invoke-Docker run --rm --network none --read-only --cap-drop ALL --memory 128m --memory-swap 128m --pids-limit 32 -v "${volume}:/state:ro" -v "${dir}:/run/secrets:ro" -v "${checkpoint}:/checkpoint" datacube-api:local node /app/installation/src/idp-checkpoint.ts
                if ($script:DockerExit -ne 0) { foreach ($container in $containers) { $null = Invoke-Docker start $container }; Fail 'Identity checkpoint failed. Existing configuration preserved.' }
            } else {
                # Prepared but never initialized configuration: no signature status to copy.
                Copy-Item -LiteralPath $configPath -Destination (Join-Path $checkpoint 'dex_config')
            }
        }
    }
    foreach ($name in $tlsNames) { if ($prepared.tls.PSObject.Properties[$name]) { Write-Secret $name ([string]$prepared.tls.$name) } }
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'idp_legacy_users'))) { Write-Secret 'idp_legacy_users' (ConvertTo-Json -InputObject @($prepared.legacy) -Depth 10 -Compress) }
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'browser_setup_ticket'))) { Write-Secret 'browser_setup_ticket' ($prepared.ticket | ConvertTo-Json -Compress) }
    Write-Secret 'dex_config' ($prepared.config | ConvertTo-Json -Depth 15 -Compress)
    Write-Secret 'browser_identity_initialized' '1'
    # Exact host including door. Exceptions only for internal healthcheck, never for authentication.
    if (-not $prepared.gatewayOrigin) { Fail 'Gateway origin configuration missing.' }
    Write-TextFile (Join-Path $DatacubeHome 'gateway-origin.conf') ([string]$prepared.gatewayOrigin)
}

function Open-BrowserSetup {
    try {
        $state = Invoke-RestMethod -Uri "$PublicUrl/auth/state" -TimeoutSec 10
        if (-not $state.setupRequired) {
            # CLI's first guided execution (DATACUBE_NO_BROWSER=1): CLI opens the browser and shows the address.
            if ($env:DATACUBE_NO_BROWSER -eq '1') { Write-Progress-Mark 'setup-ready'; return }
            Start-Process "$PublicUrl/"; return
        }
    } catch { Fail 'Datacube did not become ready for sign-in.' }
    $ticket = (New-RandomBase64).TrimEnd('=').Replace('+','-').Replace('/','_')
    Write-Secret 'browser_setup_ticket' (@{token=$ticket;expiresAt=[DateTime]::UtcNow.AddMinutes(10).ToString('o')} | ConvertTo-Json -Compress)
    # Fragment does not travel to the server or logs. Frontend removes it before any request.
    # With DATACUBE_NO_BROWSER=1 CLI reads the link to the secret file (only this user) and opens the browser: it never leaves the script screen.
    if ($env:DATACUBE_NO_BROWSER -eq '1') { Write-Progress-Mark 'setup-ticket'; $ticket = $null; return }
    Start-Process "$PublicUrl/auth/setup#setup=$ticket"
    $ticket = $null
}
