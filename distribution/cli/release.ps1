# Installation package (F4 Installer): read by datacube.ps1. Mirror release.sh (same rules and texts).
# With distribution\release.json, Datacube images come ready from the record, pinned by digest, and nothing is built.
# DATACUBE_PROGRESS=1 prints milestones::datacube-progress:: <step> [detail]" that the first guided CLI execution reads.
$ReleaseFile = Join-Path $DistDir 'release.json'
$script:ReleaseMode = Test-Path -LiteralPath $ReleaseFile
$script:Release = $null
if ($script:ReleaseMode) {
    try { $script:Release = Get-Content -Raw -Encoding UTF8 -LiteralPath $ReleaseFile | ConvertFrom-Json } catch { $script:Release = $null }
}

function Write-Progress-Mark([string]$Text) {
    if ($env:DATACUBE_PROGRESS -eq '1') { Write-Host "::datacube-progress:: $Text" }
}

function Get-ReleaseVersion {
    if (-not $script:Release -or -not ($script:Release.version -match '^[0-9A-Za-z.+-]+$')) { Fail 'release.json inválido: baixe o pacote de instalação de novo.' }
    return [string]$script:Release.version
}

# Pairs nome/ref of a block ("images" or "pull"). Only refs pinned by digest are accepted.
function Get-ReleaseRefs([string]$Block) {
    $result = @()
    if (-not $script:Release) { return $result }
    $node = $script:Release.PSObject.Properties[$Block]
    if (-not $node -or -not $node.Value) { return $result }
    foreach ($p in $node.Value.PSObject.Properties) {
        $ref = [string]$p.Value
        if ($p.Name -match '^[a-z0-9][a-z0-9_.-]*$' -and $ref -match '^[a-z0-9][a-z0-9_./:-]*@sha256:[0-9a-f]{64}$') {
            $result += , @($p.Name, $ref)
        }
    }
    return $result
}

function Invoke-ReleasePull([string]$Name, [string]$Ref) {
    $null = Invoke-Docker image inspect $Ref
    if ($script:DockerExit -eq 0) { Write-Progress-Mark "download $Name cached"; return $true }
    $null = Invoke-Docker pull --quiet $Ref
    if ($script:DockerExit -ne 0) { return $false }
    Write-Progress-Mark "download $Name"
    return $true
}

# Lower what is missing and give the Datacube images the local name Compose uses (datacube-api:local...).
# With -Only, just the Datacube images with those names.
function Install-ReleaseImages([string[]]$Only = @()) {
    $images = @(Get-ReleaseRefs 'images')
    if ($images.Count -eq 0) { Fail 'release.json sem imagens: baixe o pacote de instalação de novo.' }
    foreach ($pair in $images) {
        if ($Only.Count -gt 0 -and $Only -notcontains $pair[0]) { continue }
        if (-not (Invoke-ReleasePull $pair[0] $pair[1])) { Fail "não consegui baixar a imagem $($pair[0]). Confira a internet e rode de novo: o que já baixou fica." }
        $null = Invoke-Docker tag $pair[1] "$($pair[0]):local"
        if ($script:DockerExit -ne 0) { Fail "não consegui preparar a imagem $($pair[0])." }
    }
    if ($Only.Count -gt 0) { return }
    foreach ($pair in @(Get-ReleaseRefs 'pull')) {
        if (-not (Invoke-ReleasePull $pair[0] $pair[1])) { Fail "não consegui baixar a imagem $($pair[0]). Confira a internet e rode de novo: o que já baixou fica." }
    }
}

# Only the API image (setup, browser identity). Return $true when it is ready.
function Initialize-ApiImage {
    if ($script:ReleaseMode) { Install-ReleaseImages @('datacube-api'); return $true }
    $null = Invoke-Docker build --quiet -t datacube-api:local -f (Join-Path $RepoDir 'platform\Dockerfile') (Join-Path $RepoDir 'platform')
    return ($script:DockerExit -eq 0)
}

function Assert-NotReleaseForDev {
    if ($script:ReleaseMode) { Fail 'o modo dev precisa do código-fonte (um checkout do repositório); esta instalação veio do pacote pronto.' }
}
