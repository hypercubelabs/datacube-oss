# PowerShell 7 Microsoft.PowerShell.Utility module double (core editing, version larger than 5.1): whoever finds it first in PSModulePath in powershell.exe 5.1
# cannot load it, and Get-FileHash and Select-String "som" (that's what dropped gate.ps1 in Windows CI). Only exports these two commands to the rest of
# PowerShell 5.1 to remain intact in the tests.
@{
    ModuleVersion = '7.0.0.0'
    GUID = '1da87e53-152b-403e-98dc-74d7b4d63d59'
    PowerShellVersion = '7.0'
    CompatiblePSEditions = @('Core')
    CmdletsToExport = @('Get-FileHash', 'Select-String')
    NestedModules = @('Microsoft.PowerShell.Utility.dll')
}
