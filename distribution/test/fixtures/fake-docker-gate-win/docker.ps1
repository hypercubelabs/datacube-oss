# `docker` double for F1 gate tests on PowerShell (fake-docker-gate/docker mirror, which is sh).
#   FAKE_GATE_FAIL expression (-match) on the test command: the test container whose command to marry comes with code 1 in `start`
#   FAKE_COMPOSE_FAIL expression (-match) on the arguments of `docker compose`: the call to marry comes with code 1
#   FAKE_GATE_IDP_LEFT=1 `docker ps -aq` finds a idp-teste (abbreviation of an anterior
#   gate) FAKE_GATE_RESTORED_LEFT=1 `docker ps/network ls/volume ls` find container, network and volume of restored project (<project>-gate), leftover from a broken gate
#   FAKE_GATE_RUNTIME_PRESENT=1 Python runtime image (python@sha256:...) is already in Docker; without this, her `image inspect` fails and the gate has to download
#   it FAKE_PULL_FAIL=1 `docker pull` failure
#   FAKE_GATE_SERVICES_UP=1 makes docker compose ps -q <service> return a running container.
[System.IO.File]::AppendAllText($env:FAKE_DOCKER_LOG, (($args -join ' ') + "`n"))
$joined = $args -join ' '
switch ($args[0]) {
    'info' {
        if ($joined -like '*MemTotal*') { Write-Output '8000000000' } elseif ($joined -like '*Architecture*') { Write-Output 'x86_64' }
        exit 0
    }
    'compose' {
        if ($args[1] -eq 'version') { Write-Output '2.38.2'; exit 0 }
        if ($env:FAKE_COMPOSE_FAIL -and ($joined -match $env:FAKE_COMPOSE_FAIL)) { exit 1 }
        if ($env:FAKE_GATE_SERVICES_UP -eq '1' -and $joined -match ' ps .*-q') { Write-Output 'id-servico' }
        exit 0
    }
    'image' {
        if ($joined -like '*python@sha256*') {
            if ($env:FAKE_GATE_RUNTIME_PRESENT -eq '1') { Write-Output 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'; exit 0 }
            exit 1
        }
        Write-Output 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
        exit 0
    }
    'pull' {
        if ($env:FAKE_PULL_FAIL) { [Console]::Error.WriteLine('pull falhou (simulado)'); exit 1 }
        exit 0
    }
    'network' {
        if ($args[1] -eq 'ls' -and $env:FAKE_GATE_RESTORED_LEFT -eq '1') { Write-Output 'id-rede-restaurada' }
        exit 0
    }
    'volume' {
        if ($args[1] -eq 'create') { Write-Output $args[2]; exit 0 }
        if ($args[1] -eq 'inspect') { exit 1 }
        if ($args[1] -eq 'ls' -and $env:FAKE_GATE_RESTORED_LEFT -eq '1') { Write-Output 'datacube-gate_pgdata' }
        exit 0
    }
    'create' {
        $name = ''
        for ($i = 0; $i -lt $args.Count - 1; $i++) { if ($args[$i] -eq '--name') { $name = [string]$args[$i + 1] } }
        [System.IO.File]::WriteAllText("$($env:FAKE_DOCKER_LOG).create.$name", ($args -join ' '))
        exit 0
    }
    'start' {
        $name = [string]$args[$args.Count - 1]
        $file = "$($env:FAKE_DOCKER_LOG).create.$name"
        $created = if (Test-Path -LiteralPath $file) { [System.IO.File]::ReadAllText($file) } else { '' }
        $marker = 'datacube-portao-teste '
        $at = $created.IndexOf($marker)
        $command = if ($at -ge 0) { $created.Substring($at + $marker.Length) } else { $created }
        if ($env:FAKE_GATE_FAIL -and ($command -match $env:FAKE_GATE_FAIL)) { Write-Output "  FALHOU  (simulado) $command"; exit 1 }
        Write-Output "  ok      (simulado) $command"
        exit 0
    }
    'ps' {
        if ($joined -like '*service=idp-teste*' -and $env:FAKE_GATE_IDP_LEFT -eq '1') { Write-Output 'id-idp-teste' }
        if ($joined -like '*project=datacube-gate*' -and $env:FAKE_GATE_RESTORED_LEFT -eq '1') { Write-Output 'id-restaurada' }
        exit 0
    }
}
exit 0
