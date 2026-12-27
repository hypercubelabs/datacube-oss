@echo off
rem datacube: instalacao compacta do Datacube com um comando (Windows). Sem Node: usa o PowerShell que ja vem no Windows.
rem Uso: datacube doctor ^| up [--force] ^| down ^| status ^| logs [-f] [servico] ^| purge --yes ^| backup ^| restore ^<backup^> ^| ledger-export
rem O -ExecutionPolicy Bypass vale so para este processo; nenhuma configuracao do usuario e alterada.
rem Portao da F1 (DAT-37): datacube gate f1 --lite ^| --suite [--report-dir PASTA] [--keep] [--skip-c]; os argumentos seguem para o datacube.ps1.
setlocal
rem O powershell.exe 5.1 herda o PSModulePath de quem chamou. Vindo de um pwsh 7 (terminal PowerShell 7, runner da CI) ele acha primeiro os modulos
rem do 7 e nao consegue carrega-los (Get-Acl, Get-CimInstance...). Limpar faz o PowerShell usar os caminhos padrao dele.
set "PSModulePath="
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0datacube.ps1" %*
exit /b %ERRORLEVEL%
