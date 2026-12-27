# Explicitly disposable test; root executes in serial window after building API and IdP candidates.
# Never selects projeto/volume from the installation. Synthetic account only lives in this harness and is removed at last.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$owned = 'dat55-auth-' + [Guid]::NewGuid().ToString('N').Substring(0,12)
$private = Join-Path ([IO.Path]::GetTempPath()) $owned
New-Item -ItemType Directory -Path $private | Out-Null
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false)
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))
Set-Acl -LiteralPath $private -AclObject $acl
function Invoke-HarnessDocker([string[]]$Arguments) { & docker.exe @Arguments; if ($LASTEXITCODE -ne 0) { throw 'isolated Docker operation failed' } }
try {
    $env:DATACUBE_AUTH_HARNESS_DIR = $private
    & node (Join-Path $repo 'platform/installation/test/integration/prepare-dex.ts')
    if ($LASTEXITCODE -ne 0) { throw 'preparation failed' }
    Invoke-HarnessDocker @('network','create','--internal',$owned)
    Invoke-HarnessDocker @('volume','create',$owned)
    $idpArgs = @('run','-d','--name',$owned,'--network',$owned,'--network-alias','idp','--memory','128m','--memory-swap','128m','--cpus','0.5','--pids-limit','64','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','-v',"${owned}:/var/dex")
    foreach ($name in 'dex_config','idp_ca','idp_server_key','idp_server_cert') { $idpArgs += @('-v',"${private}/keys/${name}:/run/secrets/${name}:ro") }
    Invoke-HarnessDocker ($idpArgs + @('datacube-idp:local','dex','serve','/run/secrets/dex_config'))
    for ($i=0;$i -lt 20;$i++) { & docker exec $owned wget -q -O /dev/null http://127.0.0.1:5556/auth/identity/.well-known/openid-configuration; if ($LASTEXITCODE -eq 0) { break }; Start-Sleep -Milliseconds 500 }
    $probe = @('run','--rm','--name',"$owned-probe",'--network',$owned,'--memory','256m','--memory-swap','256m','--cpus','1','--pids-limit','64','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges')
    foreach ($name in 'idp_ca','idp_client_key','idp_client_cert') { $probe += @('-v',"${private}/keys/${name}:/run/secrets/${name}:ro") }
    $probe += @('-v',"${private}/operator.json:/fixture/operator.json:ro",'-v',"${repo}/platform/installation/test/integration/dex-runtime.ts:/app/installation/test/integration/dex-runtime.ts:ro",'datacube-api:local','node','/app/installation/test/integration/dex-runtime.ts')
    Invoke-HarnessDocker $probe
    Invoke-HarnessDocker @('restart',$owned)
    for ($i=0;$i -lt 20;$i++) { & docker exec $owned wget -q -O /dev/null http://127.0.0.1:5556/auth/identity/.well-known/openid-configuration; if ($LASTEXITCODE -eq 0) { break }; Start-Sleep -Milliseconds 500 }
    Invoke-HarnessDocker ($probe + 'verify-restart')
} finally {
    $ErrorActionPreference = 'Continue'
    & docker rm -f "$owned-probe" $owned 2>$null | Out-Null
    & docker volume rm $owned 2>$null | Out-Null
    & docker network rm $owned 2>$null | Out-Null
    Remove-Item Env:DATACUBE_AUTH_HARNESS_DIR -ErrorAction SilentlyContinue
    $resolved = [IO.Path]::GetFullPath($private)
    if ($resolved.StartsWith([IO.Path]::GetFullPath([IO.Path]::GetTempPath()),[StringComparison]::OrdinalIgnoreCase) -and (Split-Path -Leaf $resolved) -eq $owned) { Remove-Item -LiteralPath $resolved -Recurse -Force }
}
