# PowerShell 7 Microsoft.PowerShell.Security module double (core editing, version larger than 5.1): whoever finds
# it first in PSModulePath 5.1 powershell.exe cannot load it, equal to the IC runner and a pwsh 7 terminal.
@{
    ModuleVersion = '7.0.0.0'
    GUID = 'a94c8c7e-9810-47c0-b8af-65089c13591c'
    PowerShellVersion = '7.0'
    CompatiblePSEditions = @('Core')
    CmdletsToExport = @('Get-Acl', 'Set-Acl')
    NestedModules = @('Microsoft.PowerShell.Security.dll')
}
