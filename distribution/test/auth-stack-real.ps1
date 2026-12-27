# Root executes in serial window. It does not build images or select user installation features.
# Logical origin 127.0.0.1:18470, no host listener: probe uses native HTTP by internal network.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$owned = 'dat55-full-' + [Guid]::NewGuid().ToString('N')
$private = Join-Path ([IO.Path]::GetTempPath()) $owned
$stage = 'preflight'
$failed = $false
$dockerExe = (Get-Command docker.exe -CommandType Application).Source
function Invoke-AuthHarnessDocker([string[]]$Arguments) {
    & $dockerExe @Arguments
    if ($LASTEXITCODE -ne 0) { throw 'authentication harness operation failed' }
}
function Mount-Key([string]$Name) { return @('-v',"${private}/keys/${Name}:/run/secrets/${Name}:ro") }
function Wait-AuthHarness([string]$Container, [string[]]$Command) {
    for ($i=0; $i -lt 60; $i++) {
        & $dockerExe exec $Container @Command 2>$null | Out-Null
        if ($LASTEXITCODE -eq 0) { return }
        Start-Sleep -Milliseconds 500
    }
    throw 'authentication harness readiness failed'
}
try {
    # Local images candidates already built by root; no auto local tag pull.
    foreach ($image in @('datacube-api:local','datacube-idp:local','datacube-gateway:local')) {
        Invoke-AuthHarnessDocker @('image','inspect',$image,'--format','{{.Id}}') | Out-Null
    }
    $lock = Get-Content -Raw -LiteralPath (Join-Path $repo 'distribution/lock/images.lock.json') | ConvertFrom-Json
    $pgImage = [string]($lock.images | Where-Object { $_.name -eq 'postgres' }).ref
    if ($pgImage -notmatch '^pgvector/pgvector@sha256:[a-f0-9]{64}$') { throw 'invalid PostgreSQL image lock' }
    Invoke-AuthHarnessDocker @('image','inspect',$pgImage,'--format','{{.Id}}') | Out-Null
    New-Item -ItemType Directory -Path $private | Out-Null
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false)
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))
    Set-Acl -LiteralPath $private -AclObject $acl
    $stage = 'prepare'
    $env:DATACUBE_AUTH_HARNESS_DIR = $private
    & node (Join-Path $repo 'platform/installation/test/integration/prepare-auth-stack.ts')
    if ($LASTEXITCODE -ne 0) { throw 'fixture failed' }
    Invoke-AuthHarnessDocker @('network','create','--internal','--label',"datacube.auth-harness=$owned",$owned) | Out-Null
    foreach ($suffix in @('pg','idp')) { Invoke-AuthHarnessDocker @('volume','create','--label',"datacube.auth-harness=$owned","$owned-$suffix") | Out-Null }
    $common = @('--network',$owned,'--label',"datacube.auth-harness=$owned",'--read-only','--security-opt','no-new-privileges','--log-driver','none')
    $stage = 'postgres'
    $pg = @('run','-d','--pull','never','--name',"$owned-pg",'--network-alias','postgres') + $common + @('--memory','256m','--memory-swap','256m','--cpus','0.5','--pids-limit','128','--cap-drop','ALL')
    foreach ($cap in @('CHOWN','DAC_OVERRIDE','FOWNER','SETGID','SETUID')) { $pg += @('--cap-add',$cap) }
    $pg += @('--tmpfs','/tmp:size=16m,mode=1777','--tmpfs','/var/run/postgresql:size=8m,mode=1777','-v',"${owned}-pg:/var/lib/postgresql",'-e','POSTGRES_DB=datacube','-e','POSTGRES_USER=postgres','-e','POSTGRES_PASSWORD_FILE=/run/secrets/pg_superuser_password')
    $pg += Mount-Key 'pg_superuser_password'
    $pg += @($pgImage,'postgres','-c','shared_buffers=32MB','-c','maintenance_work_mem=16MB','-c','work_mem=2MB','-c','max_connections=20','-c','log_min_error_statement=panic','-c','log_statement=none')
    Invoke-AuthHarnessDocker $pg | Out-Null
    Wait-AuthHarness "$owned-pg" @('pg_isready','-U','postgres','-d','datacube','-h','127.0.0.1')
    $stage = 'bootstrap'
    $bootstrap = @('run','--rm','--pull','never','--name',"$owned-bootstrap") + $common + @('--memory','192m','--memory-swap','192m','--cpus','1','--pids-limit','64','--cap-drop','ALL','-e','DATACUBE_DATABASE_ADMIN_URL_FILE=/run/secrets/admin_database_url','-e','DATACUBE_APP_PASSWORD_FILE=/run/secrets/app_password')
    foreach ($key in @('admin_database_url','app_password')) { $bootstrap += Mount-Key $key }
    Invoke-AuthHarnessDocker ($bootstrap + @('datacube-api:local','node','/app/installation/src/cli.ts','bootstrap')) | Out-Null
    $stage = 'identity'
    $idp = @('run','-d','--pull','never','--name',"$owned-idp",'--network-alias','idp') + $common + @('--memory','128m','--memory-swap','128m','--cpus','0.5','--pids-limit','64','--cap-drop','ALL','-v',"${owned}-idp:/var/dex")
    foreach ($key in @('dex_config','idp_ca','idp_server_key','idp_server_cert')) { $idp += Mount-Key $key }
    Invoke-AuthHarnessDocker ($idp + @('datacube-idp:local','dex','serve','/run/secrets/dex_config')) | Out-Null
    Wait-AuthHarness "$owned-idp" @('wget','-q','-O','/dev/null','http://127.0.0.1:5556/auth/identity/.well-known/openid-configuration')
    $stage = 'api'
    $api = @('run','-d','--pull','never','--name',"$owned-api",'--network-alias','api') + $common + @('--memory','512m','--memory-swap','512m','--cpus','1','--pids-limit','128','--cap-drop','ALL','--user','1000:1000')
    $apiEnv = @('NODE_ENV=production','NODE_OPTIONS=--max-old-space-size=200','HOST=0.0.0.0','PORT=8080',
        'DATACUBE_DATABASE_URL_FILE=/run/secrets/app_database_url','DATACUBE_CURSOR_KEY_FILE=/run/secrets/cursor_key','DATACUBE_POLICY_KEY_FILE=/run/secrets/policy_key','DATACUBE_SECRET_KEY_FILE=/run/secrets/secret_key',
        'DATACUBE_BROWSER_ORIGIN=http://127.0.0.1:18470','DATACUBE_OIDC_ISSUER=http://127.0.0.1:18470/auth/identity','DATACUBE_OIDC_AUDIENCE=datacube-api','DATACUBE_OIDC_JWKS_URI=http://idp:5556/auth/identity/keys','DATACUBE_OIDC_ALLOW_INSECURE_HTTP=true','DATACUBE_OIDC_SCOPES=off','DATACUBE_DEFAULT_TENANT=installation','DATACUBE_DEFAULT_WORKSPACE=default')
    foreach ($entry in $apiEnv) { $api += @('-e',$entry) }
    foreach ($key in @('app_database_url','cursor_key','policy_key','secret_key','idp_ca','idp_client_key','idp_client_cert','idp_legacy_users','browser_setup_ticket')) { $api += Mount-Key $key }
    Invoke-AuthHarnessDocker ($api + @('datacube-api:local','node','/app/api/src/server.ts')) | Out-Null
    Wait-AuthHarness "$owned-api" @('node','-e',"fetch('http://127.0.0.1:8080/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))")
    $stage = 'gateway'
    $gateway = @('run','-d','--pull','never','--name',"$owned-gateway",'--network-alias','gateway') + $common + @('--memory','32m','--memory-swap','32m','--cpus','0.25','--pids-limit','64','--cap-drop','ALL','--user','101:101','--tmpfs','/tmp:size=16m,mode=1777','-v',"${private}/gateway-origin.conf:/etc/nginx/datacube-origin.conf:ro",'-v',"${repo}/distribution/compose/config/nginx.conf:/etc/nginx/nginx.conf:ro")
    Invoke-AuthHarnessDocker ($gateway + @('datacube-gateway:local')) | Out-Null
    Wait-AuthHarness "$owned-gateway" @('wget','-q','-O','/dev/null','http://127.0.0.1:8080/gateway-health')
    $probe = @('run','--rm','--pull','never','--name',"$owned-probe") + $common + @('--memory','256m','--memory-swap','256m','--cpus','1','--pids-limit','64','--cap-drop','ALL','-v',"${private}/probe:/fixture",'-v',"${repo}/platform/installation/test/integration/auth-stack-runtime.ts:/app/installation/test/integration/auth-stack-runtime.ts:ro")
    $probe += Mount-Key 'app_database_url'
    $probe += @('datacube-api:local','node','/app/installation/test/integration/auth-stack-runtime.ts')
    $stage = 'flow'
    Write-Output 'AUTH_STACK running real HTTP flow; production rate limits preserved.'
    Invoke-AuthHarnessDocker $probe
    $stage = 'restart'
    Invoke-AuthHarnessDocker @('restart',"$owned-api","$owned-idp") | Out-Null
    Wait-AuthHarness "$owned-idp" @('wget','-q','-O','/dev/null','http://127.0.0.1:5556/auth/identity/.well-known/openid-configuration')
    Wait-AuthHarness "$owned-api" @('node','-e',"fetch('http://127.0.0.1:8080/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))")
    $stage = 'persistence'
    Invoke-AuthHarnessDocker ($probe + 'verify-restart')
} catch {
    $failed = $true
    Write-Output "AUTH_STACK orchestration failed at $stage"
} finally {
    $ErrorActionPreference = 'Continue'
    # Only the calculated names of this invocation; never enumerar/deletar projects or directories by prefix.
    if ($owned -match '^dat55-full-[a-f0-9]{32}$') {
        foreach ($suffix in @('probe','gateway','api','idp','bootstrap','pg')) { & $dockerExe rm -f "$owned-$suffix" 2>$null | Out-Null }
        foreach ($suffix in @('idp','pg')) { & $dockerExe volume rm "$owned-$suffix" 2>$null | Out-Null }
        & $dockerExe network rm $owned 2>$null | Out-Null
        $resolved = [IO.Path]::GetFullPath($private)
        $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\','/') + [IO.Path]::DirectorySeparatorChar
        if ($resolved.StartsWith($tempRoot,[StringComparison]::OrdinalIgnoreCase) -and (Split-Path -Leaf $resolved) -eq $owned -and (Test-Path -LiteralPath $resolved)) { Remove-Item -LiteralPath $resolved -Recurse -Force }
    }
    Remove-Item Env:DATACUBE_AUTH_HARNESS_DIR -ErrorAction SilentlyContinue
}
if ($failed) { exit 1 }
