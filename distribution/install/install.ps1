# Datacube installer for Windows (F4, DAT-193 Installer). Use in PowerShell:
#
#   irm https://datacube.hypercubelabs.xyz/install.ps1
#
# Install only the `datacube` command (the CLI in single file and a Node 24 only of it) in %USERPROFILE%\.datacube and put the
# bin folder in your user's PATH. Datacube itself is downloaded later when you run `datacube`. No administrator, no install Node.
#
# Variables: DATACUBE_ROOT, DATACUBE_RELEASES_URL (HTTPS or github:owner/repo), DATACUBE_RELEASES_TOKEN (GitHub).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

& {
    $NodeVersion = '24.24.0'
    $Root = if ($env:DATACUBE_ROOT) { $env:DATACUBE_ROOT } else { Join-Path $env:USERPROFILE '.datacube' }
    $Source = if ($env:DATACUBE_RELEASES_URL) { $env:DATACUBE_RELEASES_URL } else { 'https://datacube.hypercubelabs.xyz/releases' }
    $Token = $env:DATACUBE_RELEASES_TOKEN

    function Stop-Install([string]$Text) { Write-Host ''; Write-Host "Datacube could not be installed: $Text" -ForegroundColor Red; throw 'datacube-install-failed' }
    function Get-Sha256([string]$Path) { (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant() }

    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
    Write-Host 'Setting up Datacube...'
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("datacube-" + [Guid]::NewGuid().ToString('n'))
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
        $credentials = Join-Path $Root 'credentials.json'
        if ($Source.StartsWith('github:') -and -not $Token -and (Test-Path -LiteralPath $credentials)) {
            try {
                $saved = Get-Content -Raw -LiteralPath $credentials | ConvertFrom-Json
                if ($saved.source -ceq $Source) { $Token = $saved.releasesToken }
            } catch { }
        }
        if ($Source.StartsWith('github:') -and -not $Token) {
            Write-Host ''
            Write-Host 'Enter the access key for the configured GitHub repository.'
            $secure = Read-Host 'Access key' -AsSecureString
            $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
            try { $Token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
            if (-not $Token) { Stop-Install 'no access key.' }
        }

        $script:assets = $null
        function Get-Asset([string]$Name, [string]$OutFile) {
            if ($Source.StartsWith('github:')) {
                $repo = $Source.Substring(7)
                $headers = @{ Authorization = "Bearer $Token"; 'User-Agent' = 'datacube-install' }
                if (-not $script:assets) {
                    try { $script:assets = (Invoke-RestMethod -Headers ($headers + @{ Accept = 'application/vnd.github+json' }) -Uri "https://api.github.com/repos/$repo/releases/latest").assets }
                    catch { Stop-Install 'the access key did not work (or there is no internet). Check it and try again.' }
                }
                $asset = $script:assets | Where-Object { $_.name -eq $Name } | Select-Object -First 1
                if (-not $asset) { Stop-Install "the latest release has no $Name." }
                try { Invoke-WebRequest -UseBasicParsing -Headers ($headers + @{ Accept = 'application/octet-stream' }) -Uri $asset.url -OutFile $OutFile }
                catch { Stop-Install "could not download $Name." }
            } else {
                try { Invoke-WebRequest -UseBasicParsing -Uri ($Source.TrimEnd('/') + '/' + $Name) -OutFile $OutFile }
                catch { Stop-Install "could not download $Name from $Source." }
            }
        }

        # --- CLI --------------------------------------------------------------------------------------------------
        $manifestFile = Join-Path $tmp 'manifest.json'
        Get-Asset 'manifest.json' $manifestFile
        $manifest = Get-Content -Raw -LiteralPath $manifestFile | ConvertFrom-Json
        if (-not $manifest.cli -or -not ($manifest.cli.sha256 -match '^[0-9a-f]{64}$')) { Stop-Install 'the release manifest has no CLI.' }
        $cliTmp = Join-Path $tmp 'datacube.mjs'
        Get-Asset $manifest.cli.file $cliTmp
        if ((Get-Sha256 $cliTmp) -ne $manifest.cli.sha256) { Stop-Install 'the downloaded CLI is damaged (checksum mismatch). Try again.' }

        # --- CLI Node 24 only (nodejs.org, granted by the official SHASUMS256) ------------------------------------------
        $nodeDir = Join-Path $Root "runtime\node-v$NodeVersion"
        if (-not (Test-Path -LiteralPath (Join-Path $nodeDir 'node.exe'))) {
            $zipName = "node-v$NodeVersion-win-$arch.zip"
            $sums = Join-Path $tmp 'SHASUMS256.txt'
            $zip = Join-Path $tmp $zipName
            try {
                Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/v$NodeVersion/SHASUMS256.txt" -OutFile $sums
                Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/v$NodeVersion/$zipName" -OutFile $zip
            } catch { Stop-Install "could not download Node.js $NodeVersion." }
            $expected = (Get-Content -LiteralPath $sums | Where-Object { $_ -match "\s$([regex]::Escape($zipName))$" } | Select-Object -First 1) -replace '\s.*$', ''
            if (-not $expected -or (Get-Sha256 $zip) -ne $expected) { Stop-Install 'the Node.js download is damaged (checksum mismatch).' }
            $unpack = Join-Path $tmp 'node'
            Expand-Archive -LiteralPath $zip -DestinationPath $unpack -Force
            New-Item -ItemType Directory -Force -Path (Join-Path $Root 'runtime') | Out-Null
            if (Test-Path -LiteralPath $nodeDir) { Remove-Item -Recurse -Force -LiteralPath $nodeDir }
            Move-Item -LiteralPath (Join-Path $unpack "node-v$NodeVersion-win-$arch") -Destination $nodeDir
        }

        $cliDir = Join-Path $Root 'cli'
        $binDir = Join-Path $Root 'bin'
        New-Item -ItemType Directory -Force -Path $cliDir, $binDir | Out-Null
        Move-Item -Force -LiteralPath $cliTmp -Destination (Join-Path $cliDir 'datacube.mjs')
        $launcher = "@echo off`r`n`"%~dp0..\runtime\node-v$NodeVersion\node.exe`" `"%~dp0..\cli\datacube.mjs`" %*`r`n"
        [IO.File]::WriteAllText((Join-Path $binDir 'datacube.cmd'), $launcher, (New-Object System.Text.UTF8Encoding($false)))

        if ($Token -and -not $env:DATACUBE_RELEASES_TOKEN) {
            [IO.File]::WriteAllText($credentials, (@{ source = $Source; releasesToken = $Token } | ConvertTo-Json -Compress), (New-Object System.Text.UTF8Encoding($false)))
        }

        # ----- User configuration
        $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
        $parts = @(); if ($userPath) { $parts = $userPath.Split(';') | Where-Object { $_ } }
        if ($parts -notcontains $binDir) {
            [Environment]::SetEnvironmentVariable('Path', (@($parts) + $binDir) -join ';', 'User')
        }
        if (($env:Path.Split(';')) -notcontains $binDir) { $env:Path = "$env:Path;$binDir" }

        Write-Host ''
        Write-Host ([char]0x2714 + ' Datacube CLI successfully installed!') -ForegroundColor Green
        Write-Host ''
        Write-Host "  Version:  $($manifest.cli.version)"
        Write-Host "  Location: $(Join-Path $binDir 'datacube.cmd')"
        Write-Host ''
        Write-Host '  Next: run datacube (or open a new terminal first)'
        Write-Host ''
    } catch {
        if ($_.Exception.Message -ne 'datacube-install-failed') { Write-Host "Datacube could not be installed: $($_.Exception.Message)" -ForegroundColor Red }
    } finally {
        Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
    }
}
