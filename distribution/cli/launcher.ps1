# Windows graphical input: no terminal, password or login token on the command line.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$installationHome = if ($env:DATACUBE_HOME) { $env:DATACUBE_HOME } else { Join-Path $repo '.datacube' }
New-Item -ItemType Directory -Force -Path $installationHome | Out-Null
try {
    # PS5.1 must use its own modules even when started by pwsh7.
    $env:PSModulePath = ''
    $process = Start-Process (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -WindowStyle Hidden -PassThru -Wait -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',('"' + (Join-Path $PSScriptRoot 'datacube.ps1') + '"'),'launch') -RedirectStandardOutput (Join-Path $installationHome 'startup.log') -RedirectStandardError (Join-Path $installationHome 'startup-error.log')
    if ($process.ExitCode -ne 0) { throw 'startup failed' }
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    [Windows.Forms.MessageBox]::Show('Datacube could not start. Check that Docker Desktop is running and enough memory and disk space are available. Your data has not been reset. Diagnostic files are in the installation folder.', 'Datacube', [Windows.Forms.MessageBoxButtons]::OK, [Windows.Forms.MessageBoxIcon]::Error) | Out-Null
}
