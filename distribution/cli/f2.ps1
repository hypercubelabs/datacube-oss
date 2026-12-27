function Invoke-Setup {
    Enter-OperationLock 'setup'
    try {
    if (Test-Path -LiteralPath (Join-Path $DatacubeHome 'secrets\dex_config')) { Fail 'Dex já configurado. Preserve a identidade existente; não refaça setup sobre dados.' }
    $email = Read-Host 'Seu email para entrar no Datacube'
    $secure = Read-Host 'Sua senha (14 caracteres no mínimo; 72 bytes no máximo)' -AsSecureString
    if (-not (Initialize-ApiImage)) { Fail 'build da configuração falhou' }
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
        $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
        $inputText = $email + "`n" + $plain + "`n" + $Port + "`n"
        $oldEncoding = $OutputEncoding
        $OutputEncoding = $Utf8NoBom
        try { $config = $inputText | & docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges --memory 128m --memory-swap 128m --pids-limit 32 datacube-api:local node /app/installation/src/setup.ts; $setupExit = $LASTEXITCODE }
        finally { $OutputEncoding = $oldEncoding }
    } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $plain = $null; $inputText = $null; $secure.Dispose() }
    if ($setupExit -ne 0) { Fail 'setup recusado' }
    Write-Secret 'dex_config' ($config -join "`n")
    Say 'Login configurado com seu usuário. Rode datacube up; após entrar, use datacube admin para registrar o primeiro administrador.'
    } finally { Exit-OperationLock }
}

function Initialize-F2Files {
    $dir = Join-Path $DatacubeHome 'secrets'
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'dex_config'))) { Fail 'Login não configurado. Rode datacube setup em um terminal; informe seu email e senha reais.' }
    if (Test-Path -LiteralPath (Join-Path $dir 'f2_initialized')) {
        foreach ($required in 'secret_key', 'runtime_signing_key', 'system_password') {
            if (-not (Test-Path -LiteralPath (Join-Path $dir $required))) { Fail "Segredo F2 ausente: restaure $required do arquivo de chaves; não será substituído." }
        }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'secret_key'))) { Write-Secret 'secret_key' (New-RandomBase64) }
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'runtime_signing_key'))) { Write-Secret 'runtime_signing_key' (New-RandomBase64) }
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'system_password'))) { Write-Secret 'system_password' (New-RandomHex) }
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'system_database_url'))) {
        $password = [IO.File]::ReadAllText((Join-Path $dir 'system_password')).Trim()
        Write-Secret 'system_database_url' "postgres://datacube_system:$password@postgres:5432/datacube"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'f2_initialized'))) { Write-Secret 'f2_initialized' '1' }
}

function Invoke-Admin {
    Set-DatacubeEnvironment
    Enter-OperationLock 'admin'
    try {
        if ($Rest -contains '--token-stdin') {
            [Console]::In.ReadToEnd() | & docker compose --project-name $Project -f $ComposeFile run --rm -T --no-deps admin
            if ($LASTEXITCODE -ne 0) { Fail 'primeiro administrador não provisionado' }
            return
        }
        Invoke-Compose run --rm -T --use-aliases --no-deps admin --browser
        if ($script:ComposeExit -ne 0) { Fail 'primeiro administrador não provisionado' }
    } finally { Exit-OperationLock }
}

function Invoke-Policy {
    Set-DatacubeEnvironment
    Enter-OperationLock 'policy'
    $oldEncoding = $OutputEncoding
    try {
        $OutputEncoding = $Utf8NoBom
        if ($Rest -contains '--token-stdin') {
            [Console]::In.ReadToEnd() | & docker compose --project-name $Project -f $ComposeFile run --rm -T --no-deps admin policy
        } else {
            [Console]::In.ReadToEnd() | & docker compose --project-name $Project -f $ComposeFile run --rm -T --use-aliases --no-deps admin policy-browser
        }
        if ($LASTEXITCODE -ne 0) { Fail 'política não publicada' }
    } finally { $OutputEncoding = $oldEncoding; Exit-OperationLock }
}
