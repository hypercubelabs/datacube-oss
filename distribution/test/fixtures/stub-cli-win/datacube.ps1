# CLI double with backup and restor (DAT-35) for the gate tests on PowerShell (stub-cli/datacube.sh mirror).
# [string]$Out: as in the real datacube.ps1, without it "--out" would marry (ambiguously) with -OutVariable and -OutBuffer of PowerShell.
param([Parameter(Position = 0)][string]$Command = '', [Parameter(Position = 1, ValueFromRemainingArguments = $true)][string[]]$Rest = @(), [string]$Out = '')
$extra = if ($env:DATACUBE_COMPOSE_EXTRA) { $env:DATACUBE_COMPOSE_EXTRA } else { 'vazio' }
$shown = "$Command $(if ($Out) { "--out $Out " })$($Rest -join ' ')".TrimEnd()
[System.IO.File]::AppendAllText($env:FAKE_DOCKER_LOG, "STUB $shown | EXTRA=$extra | PROJECT=$($env:DATACUBE_PROJECT) | HOME=$($env:DATACUBE_HOME) | LEDGER=$(if ($env:DATACUBE_LEDGER_VOLUME) { $env:DATACUBE_LEDGER_VOLUME } else { 'vazio' }) | HOLDER=$(if ($env:DATACUBE_LOCK_HOLDER) { $env:DATACUBE_LOCK_HOLDER } else { 'vazio' })`n")
function Option([string]$Name) { $i = [array]::IndexOf($Rest, $Name); if ($i -ge 0 -and $i + 1 -lt $Rest.Count) { return $Rest[$i + 1] } return '' }
switch ($Command) {
    'backup' {
        $id = 'bk-20261022T120000Z-abcd'
        New-Item -ItemType Directory -Force -Path (Join-Path (Option '--dir') $id), (Option '--keys-dir') | Out-Null
        New-Item -ItemType File -Force -Path (Join-Path (Option '--keys-dir') "$id.keys.tar") | Out-Null
        Write-Output "Backup $id concluído."
        exit ([int]($(if ($env:STUB_BACKUP_EXIT) { $env:STUB_BACKUP_EXIT } else { 0 })))
    }
    'restore' {
        New-Item -ItemType Directory -Force -Path (Join-Path (Option '--home') 'secrets') | Out-Null
        Write-Output 'Restore: exportando o ledger de exclusão da instalação de origem (datacube) antes de tudo, para nada excluído lá ficar de fora...'
        Write-Output 'Restore: subindo os demais serviços (a API responde 503 enquanto o portão estiver fechado)...'
        $code = [int]($(if ($env:STUB_RESTORE_EXIT) { $env:STUB_RESTORE_EXIT } else { 0 }))
        if ($code -ne 0) { Write-Output 'Restauração INCOMPLETA: o tráfego continua FECHADO'; exit $code }
        Write-Output "Restauração CONCLUÍDA: tráfego ABERTO em http://127.0.0.1:$(Option '--port')"
        exit 0
    }
    'ledger-export' {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Out) | Out-Null
        [System.IO.File]::WriteAllText($Out, '{"resource":"stub"}' + "`n")
        [System.IO.File]::WriteAllText("$Out.meta.json", '{"entries":1,"exportedAt":"2026-10-22T12:00:00Z"}' + "`n")
        Write-Output 'Ledger exportado: 1 entradas.'
        exit ([int]($(if ($env:STUB_LEDGER_EXIT) { $env:STUB_LEDGER_EXIT } else { 0 })))
    }
    'purge' { Write-Output 'Instalação removida.'; exit 0 }
}
exit 64
