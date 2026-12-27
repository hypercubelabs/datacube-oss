# `docker` double for datacube.ps1/.cmd (fake-docker/docker mirror, which is sh). PowerShell solves docker.ps1
# before docker.exe when this directory comes first in PATH, and delivers the arguments without going through cmd.exe.
#   FAKE_VOLUME_EXISTS=1 `docker volume inspect` finds any volume
#   FAKE_VOLUME_NAMES names (separated by space) of the volumes that `docker volume inspect` finds
#   FAKE_EXEC_EXIT=1 `docker compose exec` failure (API not ready)
#   FAKE_DOWN_EXIT=1 `docker down 'failure compose
#   FAKE_PS_RUNNING lists running services separated by spaces. Each returns id-<service>.
#   FAKE_INSPECT_CODES "id-api=137 id-worker=1": output code that `docker inspect -f ...ExitCode...` returns by container (default 0)
#   FAKE_COMPOSE_FAIL regular expression on arguments: the `docker compose` call that marries comes out with code 1
#   FAKE_IMAGE_LABEL=match `docker image inspect ...Config.Labels...` returns the datacube.dev-deps label with the current DATACUBE_DEV_DEPS
#   FAKE_PS_CREATED which `docker compose ps -a --status created -q` print
#   FAKE_CONTAINERS what `docker ps -aq` prints (containers of a project)
#   FAKE_STOP_NO_EFFECT services (separated by space) whose `docker compose stop` leaves with 0 but NOT for container
#   FAKE_GATEWAY_LEGACY_PORT=1 simulates bin conflict until update old gateway without climbing dependencies
#   $FAKE_DOCKER_LOG.ledger one line per `run ... ledger-export|ledger-load`: type.DATACUBE_LEDGER_OUT_DIR..._OUT_NAME..._IN_DIR..._IN_NAME One
#   `stop` takes the service of `ps -q` (without -a) until the next `up`, like the real Docker.
[System.IO.File]::AppendAllText($env:FAKE_DOCKER_LOG, (($args -join ' ') + "`n"))
function Code([string]$Name) { if ($env:FAKE_DOWN_EXIT -and $Name -eq 'down') { return [int]$env:FAKE_DOWN_EXIT } if ($env:FAKE_EXEC_EXIT -and $Name -eq 'exec') { return [int]$env:FAKE_EXEC_EXIT } return 0 }
switch ($args[0]) {
    'info' {
        $joined = $args -join ' '
        if ($joined -like '*MemTotal*') { Write-Output '8000000000' } elseif ($joined -like '*Architecture*') { Write-Output 'x86_64' }
        exit 0
    }
    'compose' {
        if ($args[1] -eq 'version') { Write-Output '2.38.2'; exit 0 }
        if ($env:FAKE_COMPOSE_FAIL -and (($args -join ' ') -match $env:FAKE_COMPOSE_FAIL)) { exit 1 }
        $sub = ''
        foreach ($a in $args) { if ($a -in 'build', 'up', 'run', 'exec', 'down', 'ps', 'logs', 'stop') { $sub = $a; break } }
        if ($sub -eq 'run') {
            $joinedArgs = $args -join ' '
            $kind = ''
            if ($joinedArgs -like '*ledger-export*') { $kind = 'ledger-export' } elseif ($joinedArgs -like '*ledger-load*') { $kind = 'ledger-load' }
            if ($kind) { [System.IO.File]::AppendAllText("$($env:FAKE_DOCKER_LOG).ledger", "$kind|$($env:DATACUBE_LEDGER_OUT_DIR)|$($env:DATACUBE_LEDGER_OUT_NAME)|$($env:DATACUBE_LEDGER_IN_DIR)|$($env:DATACUBE_LEDGER_IN_NAME)`n") }
        }
        $last = [string]$args[$args.Count - 1]
        if ($sub -eq 'up' -and $env:FAKE_GATEWAY_LEGACY_PORT -eq '1') {
            $migrated = "$($env:FAKE_DOCKER_LOG).gateway-migrated"
            if ($last -eq 'gateway' -and $args -contains '--no-deps') { [System.IO.File]::WriteAllText($migrated, 'released') }
            elseif ($last -eq '300' -and -not (Test-Path -LiteralPath $migrated)) { Write-Error 'legacy_port_in_use'; exit 1 }
        }
        $stopped = "$($env:FAKE_DOCKER_LOG).stopped"
        if ($sub -eq 'stop' -and -not ($env:FAKE_STOP_NO_EFFECT -and (($env:FAKE_STOP_NO_EFFECT -split ' ') -contains $last))) { [System.IO.File]::AppendAllText($stopped, "$last`n") }
        if ($sub -eq 'up') { Remove-Item -LiteralPath $stopped -Force -ErrorAction SilentlyContinue }
        if ($sub -eq 'ps' -and ($args -contains 'created')) { if ($env:FAKE_PS_CREATED) { Write-Output $env:FAKE_PS_CREATED }; exit 0 }
        if ($sub -eq 'ps') {
            $withAll = $args -contains '-a'
            if ($env:FAKE_PS_RUNNING -and (($env:FAKE_PS_RUNNING -split ' ') -contains $last)) {
                $isStopped = (Test-Path -LiteralPath $stopped) -and (@(Get-Content -LiteralPath $stopped) -contains $last)
                if ($withAll -or -not $isStopped) { Write-Output "id-$last" }
            }
        }
        exit (Code $sub)
    }
    'image' { if (($args -join ' ') -like '*.Config.Labels*') { if ($env:FAKE_IMAGE_LABEL -eq 'match') { Write-Output ('{"datacube.dev-deps":"' + $env:DATACUBE_DEV_DEPS + '"}') } else { Write-Output 'null' }; exit 0 }; Write-Output 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'; exit 0 }
    'inspect' {
        $last = [string]$args[$args.Count - 1]
        foreach ($item in ([string]$env:FAKE_INSPECT_CODES -split ' ')) {
            if ($item -and $item.Split('=')[0] -eq $last) { Write-Output $item.Split('=')[1]; exit 0 }
        }
        Write-Output '0'
        exit 0
    }
    'run' {
        # Preparation of identity (browser.ps1): returns the minimum JSON that the actual idp-configuration.ts produces.
        if (($args -join ' ') -like '*idp-configuration.ts*') { Write-Output '{"tls":{},"legacy":[],"ticket":{"token":"fake","expiresAt":"1970-01-01T00:00:00.000Z"},"config":{"issuer":"fake"}}' }
        exit 0
    }
    'ps' { if ($env:FAKE_CONTAINERS) { Write-Output $env:FAKE_CONTAINERS }; exit 0 }
    'volume' {
        if ($args[1] -eq 'create') { Write-Output $args[2]; exit 0 }
        if ($env:FAKE_VOLUME_EXISTS -eq '1' -or ($env:FAKE_VOLUME_NAMES -and (($env:FAKE_VOLUME_NAMES -split ' ') -contains $args[2]))) { exit 0 } else { exit 1 }
    }
}
exit 0
