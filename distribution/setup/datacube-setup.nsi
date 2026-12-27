; Datacube Setup para Windows.
;
; Instala só para o usuário (sem administrador), no mesmo lugar e do mesmo jeito que o install.ps1: Node próprio em
; runtime\node-v<versão>, a CLI em arquivo único em cli\datacube.mjs e o lançador bin\datacube.cmd. O Datacube em si é instalado
; pela própria CLI (`datacube setup install`), que escreve o andamento num arquivo que esta janela lê. Nenhuma lógica de
; instalação mora aqui: a janela só pergunta, mostra e chama a CLI.
;
; A CLI do Datacube (o comando `datacube`, com a conversa com a Tess) é a mesma que o Setup usa por baixo. Como no Docker Desktop,
; ela vem junto e é uma opção da tela "Where and how": marcada, a pasta bin entra no PATH do usuário e o menu Iniciar ganha o
; atalho "Datacube CLI"; desmarcada, os dois saem (os arquivos ficam, porque o Setup e o atalho do Datacube dependem deles).
;
; Montado por distribution/setup/build.mjs, que passa: VERSION, NODE_VERSION, NODE_EXE, CLI_FILE, LICENSE_FILE, OUT_FILE.

Unicode true
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "WordFunc.nsh"
!include "FileFunc.nsh"
!include "TextFunc.nsh"
!include "WinMessages.nsh"

!ifndef VERSION
  !error "VERSION não definido (use distribution/setup/build.mjs)"
!endif

Name "Datacube"
OutFile "${OUT_FILE}"
RequestExecutionLevel user
InstallDir "$PROFILE\.datacube"
SetCompressor /SOLID lzma
BrandingText "Datacube ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Datacube"
VIAddVersionKey "CompanyName" "Hypercube Labs"
VIAddVersionKey "FileDescription" "Datacube Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Apache-2.0"

!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Datacube"
!define NODE_REL "runtime\node-v${NODE_VERSION}\node.exe"
!define PROGRESS_TIMER 700

Var Port
Var Autostart
Var Cli
Var CliHint
Var Url
Var ProgressFile
Var Ticks
Var LogFile
; Controles das telas
Var hDocker
Var hDockerHint
Var hMemory
Var hDisk
Var hPort
Var mDocker
Var mMemory
Var mDisk
Var mPort
Var hSymbols
Var hInstallDocker
Var hDownloadDocker
Var hStartDocker
Var hFolder
Var hPortField
Var hAutostart
Var hCli
Var hBar
Var hStatus
Var hOpenLog
Var hRetry

; --- Aparência --------------------------------------------------------------------------------------------------------
!define MUI_ICON "assets\datacube.ico"
!define MUI_UNICON "assets\datacube.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "assets\welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "assets\welcome.bmp"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "assets\header.bmp"
!define MUI_ABORTWARNING
!define MUI_ABORTWARNING_TEXT "Quit Datacube Setup?$\r$\n$\r$\nIf the installation already started, it keeps going in the background. Open Datacube from the Start menu later."

; --- Telas ------------------------------------------------------------------------------------------------------------
!define MUI_WELCOMEPAGE_TITLE "Welcome to Datacube"
!define MUI_WELCOMEPAGE_TEXT "This installs Datacube ${VERSION} on this computer. Your data stays here, on your machine.$\r$\n$\r$\nYou will need about 6 GB of free disk and around 20 minutes the first time, while the services download.$\r$\n$\r$\nClick Next to continue."
!insertmacro MUI_PAGE_WELCOME
!define MUI_LICENSEPAGE_CHECKBOX
!define MUI_LICENSEPAGE_CHECKBOX_TEXT "I accept the license"
!insertmacro MUI_PAGE_LICENSE "${LICENSE_FILE}"
Page custom CheckShow CheckLeave
Page custom OptionsShow OptionsLeave
!define MUI_PAGE_CUSTOMFUNCTION_SHOW FilesShow
!insertmacro MUI_PAGE_INSTFILES
Page custom ProgressShow ProgressLeave
!define MUI_FINISHPAGE_TITLE "Datacube is ready"
!define MUI_FINISHPAGE_TEXT "Datacube is running at http://localhost:$Port.$\r$\n$\r$\nNext, create the first administrator in your browser.$CliHint"
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open Datacube now"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenDatacube
!define MUI_FINISHPAGE_SHOWREADME
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Add Datacube to the Start menu"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION AddStartMenu
!define MUI_FINISHPAGE_NOREBOOTSUPPORT
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

; --- Começo: a CLI e o Node vão para a pasta temporária do Setup, para conferir o computador antes de instalar -------------
Function .onInit
  InitPluginsDir
  SetOutPath "$PLUGINSDIR\cli"
  File "/oname=node.exe" "${NODE_EXE}"
  File "/oname=datacube.mjs" "${CLI_FILE}"
  StrCpy $Port "8470"
  StrCpy $Autostart ${BST_CHECKED}
  StrCpy $Cli ${BST_CHECKED}
  StrCpy $ProgressFile "$PLUGINSDIR\progress.txt"
  ; Instalação anterior: reaproveita a porta.
  ${If} ${FileExists} "$INSTDIR\state.json"
    nsExec::ExecToStack '"$PLUGINSDIR\cli\node.exe" -e "process.stdout.write(String(JSON.parse(require(\"fs\").readFileSync(process.argv[1],\"utf8\")).port||8470))" "$INSTDIR\state.json"'
    Pop $0
    Pop $1
    ${If} $0 == 0
      StrCpy $Port $1
    ${EndIf}
  ${EndIf}
FunctionEnd

; Roda a CLI escondida e devolve a saída em $R9 (código em $R8).
!macro RunCli ARGS
  System::Call 'Kernel32::SetEnvironmentVariable(t "DATACUBE_ROOT", t "$INSTDIR")i'
  System::Call 'Kernel32::SetEnvironmentVariable(t "DATACUBE_NO_INSTALLER", t "1")i'
  nsExec::ExecToStack '"$PLUGINSDIR\cli\node.exe" "$PLUGINSDIR\cli\datacube.mjs" ${ARGS}'
  Pop $R8
  Pop $R9
!macroend

; Lê a linha "item|status|texto[|tipo]" de número $R0 da saída em $R9: status em $R1, texto em $R2, tipo em $R3.
Function CheckLine
  ${WordFind} "$R9" "$\n" "+$R0" $R4
  ${WordFind} "$R4" "|" "+2" $R1
  ${WordFind} "$R4" "|" "+3" $R2
  ${WordFind} "$R4" "|" "+4" $R3
  ${If} $R3 == $R4
    StrCpy $R3 ""
  ${EndIf}
FunctionEnd

Function Mark
  ; $R1 = ok | warn | fail  ->  $R5 = símbolo
  ${If} $R1 == "ok"
    StrCpy $R5 "✓"
  ${ElseIf} $R1 == "warn"
    StrCpy $R5 "!"
  ${Else}
    StrCpy $R5 "✗"
  ${EndIf}
FunctionEnd

; --- 3. Conferência do computador --------------------------------------------------------------------------------------
Function CheckShow
  !insertmacro MUI_HEADER_TEXT "Checking this computer" "Datacube runs inside Docker. Everything else comes with it."
  nsDialogs::Create 1018
  Pop $0
  ; As marcas (✓ ! ✗) usam a fonte de símbolos do Windows; o texto, a fonte normal da janela.
  CreateFont $hSymbols "Segoe UI Symbol" 9 700
  ${NSD_CreateLabel} 0 0 10u 12u ""
  Pop $mDocker
  ${NSD_CreateLabel} 12u 0 288u 12u "Checking..."
  Pop $hDocker
  ${NSD_CreateLabel} 12u 13u 288u 20u ""
  Pop $hDockerHint
  ${NSD_CreateLabel} 0 36u 10u 12u ""
  Pop $mMemory
  ${NSD_CreateLabel} 12u 36u 288u 12u ""
  Pop $hMemory
  ${NSD_CreateLabel} 0 50u 10u 12u ""
  Pop $mDisk
  ${NSD_CreateLabel} 12u 50u 288u 12u ""
  Pop $hDisk
  ${NSD_CreateLabel} 0 64u 10u 12u ""
  Pop $mPort
  ${NSD_CreateLabel} 12u 64u 288u 20u ""
  Pop $hPort
  SendMessage $mDocker ${WM_SETFONT} $hSymbols 1
  SendMessage $mMemory ${WM_SETFONT} $hSymbols 1
  SendMessage $mDisk ${WM_SETFONT} $hSymbols 1
  SendMessage $mPort ${WM_SETFONT} $hSymbols 1
  ${NSD_CreateButton} 0 88u 120u 14u "Install Docker Desktop for me"
  Pop $hInstallDocker
  ${NSD_OnClick} $hInstallDocker InstallDocker
  ${NSD_CreateButton} 126u 88u 90u 14u "Download it myself"
  Pop $hDownloadDocker
  ${NSD_OnClick} $hDownloadDocker DownloadDocker
  ${NSD_CreateButton} 0 88u 120u 14u "Start Docker Desktop"
  Pop $hStartDocker
  ${NSD_OnClick} $hStartDocker StartDocker
  ${NSD_CreateButton} 222u 88u 70u 14u "Check again"
  Pop $0
  ${NSD_OnClick} $0 RunCheck
  ${NSD_CreateLabel} 0 112u 100% 24u "After Docker Desktop is installed, Windows may ask you to restart. Open this Setup again and it continues where it stopped."
  Pop $0
  Call RunCheck
  nsDialogs::Show
FunctionEnd

Function RunCheck
  ${NSD_SetText} $hDocker "Checking..."
  GetDlgItem $0 $HWNDPARENT 1
  EnableWindow $0 0
  !insertmacro RunCli 'setup check --port $Port'
  StrCpy $R0 1
  Call CheckLine
  Call Mark
  ${NSD_SetText} $mDocker "$R5"
  ${NSD_SetText} $hDocker "$R2"
  ShowWindow $hInstallDocker ${SW_HIDE}
  ShowWindow $hDownloadDocker ${SW_HIDE}
  ShowWindow $hStartDocker ${SW_HIDE}
  ${If} $R3 == "missing"
    ${NSD_SetText} $hDockerHint "Docker is a free program that keeps each part of Datacube in its own box."
    ShowWindow $hInstallDocker ${SW_SHOW}
    ShowWindow $hDownloadDocker ${SW_SHOW}
  ${ElseIf} $R3 == "stopped"
    ${NSD_SetText} $hDockerHint "Open Docker Desktop and wait until it says it is running, then click Check again."
    ShowWindow $hStartDocker ${SW_SHOW}
  ${Else}
    ${NSD_SetText} $hDockerHint ""
  ${EndIf}
  StrCpy $R0 2
  Call CheckLine
  Call Mark
  ${NSD_SetText} $mMemory "$R5"
  ${NSD_SetText} $hMemory "$R2"
  StrCpy $R0 3
  Call CheckLine
  Call Mark
  ${NSD_SetText} $mDisk "$R5"
  ${NSD_SetText} $hDisk "$R2"
  StrCpy $R0 4
  Call CheckLine
  ${If} $R1 == "ok"
    ${NSD_SetText} $mPort "✓"
    ${NSD_SetText} $hPort "$R2"
  ${Else}
    ${NSD_SetText} $mPort "!"
    ${NSD_SetText} $hPort "$R2. You can choose another address on the next page."
  ${EndIf}
  StrCpy $R0 5
  Call CheckLine
  !ifdef DEBUG_PAGES
    StrCpy $R1 "ok"
  !endif
  ${If} $R1 == "ok"
    GetDlgItem $0 $HWNDPARENT 1
    EnableWindow $0 1
  ${EndIf}
FunctionEnd

Function InstallDocker
  MessageBox MB_OKCANCEL|MB_ICONQUESTION "Setup will install Docker Desktop with winget. Windows asks for permission in its own window.$\r$\n$\r$\nWhen it finishes (and after a restart, if Windows asks), click Check again." IDOK +2
  Return
  ExecShell "open" "winget.exe" "install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements"
FunctionEnd

Function DownloadDocker
  ExecShell "open" "https://www.docker.com/products/docker-desktop/"
FunctionEnd

Function StartDocker
  ${If} ${FileExists} "$PROGRAMFILES64\Docker\Docker\Docker Desktop.exe"
    ExecShell "open" "$PROGRAMFILES64\Docker\Docker\Docker Desktop.exe"
  ${Else}
    MessageBox MB_OK "Open Docker Desktop from the Start menu, wait until it says it is running, then click Check again."
  ${EndIf}
FunctionEnd

Function CheckLeave
FunctionEnd

; --- 4. Onde e como -----------------------------------------------------------------------------------------------------
Function OptionsShow
  !insertmacro MUI_HEADER_TEXT "Where and how" "Choose where Datacube keeps its data and its address on this computer."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 10u "Data folder"
  Pop $0
  ${NSD_CreateText} 0 11u 230u 13u "$INSTDIR"
  Pop $hFolder
  ${NSD_CreateBrowseButton} 236u 11u 60u 13u "Change..."
  Pop $0
  ${NSD_OnClick} $0 BrowseFolder
  ${NSD_CreateLabel} 0 30u 100% 10u "Address"
  Pop $0
  ${NSD_CreateLabel} 0 43u 60u 10u "http://localhost:"
  Pop $0
  ${NSD_CreateNumber} 62u 41u 40u 13u "$Port"
  Pop $hPortField
  ${NSD_CreateCheckbox} 0 60u 100% 12u "Start Datacube when I sign in to Windows"
  Pop $hAutostart
  ${NSD_SetState} $hAutostart $Autostart
  ${NSD_CreateCheckbox} 0 74u 100% 12u "Install the Datacube CLI (the datacube command in the terminal)"
  Pop $hCli
  ${NSD_SetState} $hCli $Cli
  ${NSD_CreateLabel} 12u 87u 288u 10u "Talk to Tess and run commands from any terminal. Adds Datacube CLI to the Start menu."
  Pop $0
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:&Install"
  nsDialogs::Show
FunctionEnd

Function BrowseFolder
  ${NSD_GetText} $hFolder $0
  nsDialogs::SelectFolderDialog "Folder where Datacube keeps its data" "$0"
  Pop $0
  ${If} $0 != "error"
    ${NSD_SetText} $hFolder "$0"
  ${EndIf}
FunctionEnd

Function OptionsLeave
  ${NSD_GetText} $hFolder $INSTDIR
  ${NSD_GetText} $hPortField $Port
  ${NSD_GetState} $hAutostart $Autostart
  ${NSD_GetState} $hCli $Cli
  ${If} $Port < 1024
  ${OrIf} $Port > 65535
    MessageBox MB_OK|MB_ICONEXCLAMATION "The port must be a number from 1024 to 65535."
    Abort
  ${EndIf}
  !insertmacro RunCli 'setup check --port $Port'
  StrCpy $R0 4
  Call CheckLine
  ${If} $R1 != "ok"
    ${If} ${FileExists} "$INSTDIR\state.json"
      ; Reinstalação na mesma porta: a porta ocupada é o próprio Datacube.
      Return
    ${EndIf}
    MessageBox MB_OK|MB_ICONEXCLAMATION "$R2. Another program uses this address; choose another port."
    Abort
  ${EndIf}
FunctionEnd

; --- Arquivos: Node, CLI, lançador, atalhos e o desinstalador (segundos) ---------------------------------------------------
Function FilesShow
  SetAutoClose true
FunctionEnd

; A pasta bin no PATH do usuário: entra sem repetir e sai sem mexer no resto.
!macro PathAdd
  nsExec::Exec `"$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$$b='$INSTDIR\bin'; $$p=[Environment]::GetEnvironmentVariable('Path','User'); if(-not $$p){$$p=''}; if(($$p.Split(';')) -notcontains $$b){[Environment]::SetEnvironmentVariable('Path', (($$p.TrimEnd(';')+';'+$$b).TrimStart(';')), 'User')}"`
  Pop $0
!macroend
!macro PathRemove
  nsExec::Exec `"$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$$b='$INSTDIR\bin'; $$p=[Environment]::GetEnvironmentVariable('Path','User'); if($$p){[Environment]::SetEnvironmentVariable('Path', (($$p.Split(';') | Where-Object { $$_ -and $$_ -ne $$b }) -join ';'), 'User')}"`
  Pop $0
!macroend

; Pasta escolhida fora do perfil (a padrão, $PROFILE\.datacube, já é só do usuário): vira só do usuário atual, do SYSTEM e dos Administradores, sem herdar da pasta de cima.
; Só quando a pasta é nova, vazia ou tem apenas arquivos do Datacube: numa pasta compartilhada com outros arquivos as permissões não mudam e o instalador avisa.
; Primeiro concede, e só corta a herança se a concessão deu certo: nunca deixa o usuário sem acesso à própria pasta. Os arquivos criados depois herdam estas ACEs.
!macro SecureInstDir
  ${If} "$INSTDIR" != "$PROFILE\.datacube"
    StrCpy $R3 "1"
    ${If} ${FileExists} "$INSTDIR\*.*"
      FindFirst $R4 $R5 "$INSTDIR\*.*"
      ${DoWhile} $R5 != ""
        ${If} $R5 == "."
        ${OrIf} $R5 == ".."
        ${OrIf} $R5 == "bin"
        ${OrIf} $R5 == "cli"
        ${OrIf} $R5 == "runtime"
        ${OrIf} $R5 == "credentials.json"
        ${OrIf} $R5 == "datacube.ico"
        ${OrIf} $R5 == "state.json"
        ${OrIf} $R5 == "Uninstall Datacube.exe"
          ; arquivo do Datacube
        ${Else}
          StrCpy $R3 "0"
        ${EndIf}
        FindNext $R4 $R5
      ${Loop}
      FindClose $R4
    ${EndIf}
    ${If} $R3 == "0"
      MessageBox MB_OK|MB_ICONEXCLAMATION "The folder $INSTDIR already has other files, so its permissions were not changed. Other people who can open it can also read the Datacube files. Choose a new folder to keep them private." /SD IDOK
    ${Else}
      ReadEnvStr $R0 USERNAME
      ReadEnvStr $R1 USERDOMAIN
      StrCpy $R2 "1"
      ${If} $R0 != ""
        ${If} $R1 != ""
          StrCpy $R0 "$R1\$R0"
        ${EndIf}
        CreateDirectory "$INSTDIR"
        nsExec::Exec `"$WINDIR\System32\icacls.exe" "$INSTDIR" /grant:r "$R0:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"`
        Pop $R2
        ${If} $R2 == 0
          nsExec::Exec `"$WINDIR\System32\icacls.exe" "$INSTDIR" /inheritance:r`
          Pop $R2
        ${EndIf}
      ${EndIf}
      ${If} $R2 != 0
        MessageBox MB_OK|MB_ICONEXCLAMATION "Datacube could not restrict the permissions of $INSTDIR to your account. The folder keeps the access it inherits from its parent folder." /SD IDOK
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

Section "Datacube"
  !insertmacro SecureInstDir
  SetOutPath "$INSTDIR\runtime\node-v${NODE_VERSION}"
  File "/oname=node.exe" "${NODE_EXE}"
  SetOutPath "$INSTDIR\cli"
  File "/oname=datacube.mjs" "${CLI_FILE}"
  SetOutPath "$INSTDIR"
  File "/oname=datacube.ico" "assets\datacube.ico"
  CreateDirectory "$INSTDIR\bin"
  ; Lançador igual ao do install.ps1; fora da pasta padrão, ele também diz onde a instalação mora.
  FileOpen $0 "$INSTDIR\bin\datacube.cmd" w
  FileWrite $0 "@echo off$\r$\n"
  ${If} "$INSTDIR" != "$PROFILE\.datacube"
    FileWrite $0 'set "DATACUBE_ROOT=$INSTDIR"$\r$\n'
  ${EndIf}
  FileWrite $0 '"%~dp0..\${NODE_REL}" "%~dp0..\cli\datacube.mjs" %*$\r$\n'
  FileClose $0
  WriteUninstaller "$INSTDIR\Uninstall Datacube.exe"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "Datacube"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "Hypercube Labs"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\datacube.ico"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall Datacube.exe"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR\runtime" "/S=0K" $0 $1 $2
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" $0
  ; A CLI: `datacube` no terminal (a pasta bin no PATH do usuário, como o install.ps1) e o atalho que abre um terminal já nela.
  ${If} $Cli == ${BST_CHECKED}
    !insertmacro PathAdd
    CreateShortcut "$SMPROGRAMS\Datacube CLI.lnk" "$SYSDIR\cmd.exe" '/k "$INSTDIR\bin\datacube.cmd"' "$INSTDIR\datacube.ico" 0 SW_SHOWNORMAL "" "Talk to Tess and run Datacube commands"
    StrCpy $CliHint "$\r$\n$\r$\nTo use the Datacube CLI, open Datacube CLI from the Start menu or type datacube in a new terminal."
  ${Else}
    !insertmacro PathRemove
    Delete "$SMPROGRAMS\Datacube CLI.lnk"
    StrCpy $CliHint ""
  ${EndIf}
  Delete "$SMSTARTUP\Datacube.lnk"
  ${If} $Autostart == ${BST_CHECKED}
    CreateShortcut "$SMSTARTUP\Datacube.lnk" "$INSTDIR\bin\datacube.cmd" "start" "$INSTDIR\datacube.ico" 0 SW_SHOWMINIMIZED
  ${EndIf}
SectionEnd

; --- 5. Instalação, com a barra andando pelo arquivo de andamento da CLI -------------------------------------------------
Function ProgressShow
  !insertmacro MUI_HEADER_TEXT "Installing Datacube" "You can keep using the computer."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 12u "Getting the installer ready"
  Pop $hStatus
  ${NSD_CreateProgressBar} 0 16u 100% 12u ""
  Pop $hBar
  SendMessage $hBar ${PBM_SETRANGE32} 0 100
  ${NSD_CreateLabel} 0 36u 100% 24u "The first time, Datacube downloads its services (a few GB). It usually takes 5 to 20 minutes, depending on the internet connection."
  Pop $0
  ${NSD_CreateButton} 0 66u 90u 14u "Try again"
  Pop $hRetry
  ${NSD_OnClick} $hRetry StartInstall
  ${NSD_CreateButton} 96u 66u 90u 14u "Open the log"
  Pop $hOpenLog
  ${NSD_OnClick} $hOpenLog OpenLog
  GetDlgItem $0 $HWNDPARENT 1
  EnableWindow $0 0
  GetDlgItem $0 $HWNDPARENT 3
  EnableWindow $0 0
  Call StartInstall
  nsDialogs::Show
FunctionEnd

Function StartInstall
  ShowWindow $hOpenLog ${SW_HIDE}
  ShowWindow $hRetry ${SW_HIDE}
  SendMessage $hBar ${PBM_SETPOS} 0 0
  ${NSD_SetText} $hStatus "Getting the installer ready"
  Delete $ProgressFile
  StrCpy $Ticks 0
  System::Call 'Kernel32::SetEnvironmentVariable(t "DATACUBE_ROOT", t "$INSTDIR")i'
  System::Call 'Kernel32::SetEnvironmentVariable(t "DATACUBE_NO_INSTALLER", t "1")i'
  ExecShell "open" "$INSTDIR\${NODE_REL}" '"$INSTDIR\cli\datacube.mjs" setup install --progress-file "$ProgressFile" --port $Port' SW_HIDE
  ${NSD_CreateTimer} ProgressTick ${PROGRESS_TIMER}
FunctionEnd

Function ProgressTick
  IntOp $Ticks $Ticks + 1
  ClearErrors
  FileOpen $0 $ProgressFile r
  ${If} ${Errors}
    ; A CLI ainda não escreveu nada. Mais de 2 minutos sem nada: ela nem chegou a rodar.
    ${If} $Ticks > 170
      ${NSD_KillTimer} ProgressTick
      ${NSD_SetText} $hStatus "The installer could not start."
      ShowWindow $hRetry ${SW_SHOW}
    ${EndIf}
    Return
  ${EndIf}
  FileRead $0 $1
  FileClose $0
  ${TrimNewLines} "$1" $1
  ${WordFind} "$1" "|" "+1" $2
  ${WordFind} "$1" "|" "+2" $3
  ${If} $2 == "done"
    ${NSD_KillTimer} ProgressTick
    StrCpy $Url $3
    SendMessage $hBar ${PBM_SETPOS} 100 0
    ${NSD_SetText} $hStatus "Datacube is running"
    GetDlgItem $0 $HWNDPARENT 1
    EnableWindow $0 1
    SendMessage $HWNDPARENT ${WM_COMMAND} 1 0
  ${ElseIf} $2 == "error"
    ${NSD_KillTimer} ProgressTick
    ${WordFind} "$1" "|" "+3" $LogFile
    ${NSD_SetText} $hStatus "$3"
    ShowWindow $hRetry ${SW_SHOW}
    ${If} $LogFile != ""
    ${AndIf} $LogFile != $1
      ShowWindow $hOpenLog ${SW_SHOW}
    ${EndIf}
  ${ElseIf} $2 != ""
    SendMessage $hBar ${PBM_SETPOS} $2 0
    ${NSD_SetText} $hStatus "$3..."
  ${EndIf}
FunctionEnd

Function OpenLog
  ExecShell "open" "$LogFile"
FunctionEnd

Function ProgressLeave
FunctionEnd

; --- 6. Pronto -------------------------------------------------------------------------------------------------------------
Function OpenDatacube
  ${If} $Url == ""
    StrCpy $Url "http://localhost:$Port"
  ${EndIf}
  ExecShell "open" "$Url"
FunctionEnd

Function AddStartMenu
  CreateShortcut "$SMPROGRAMS\Datacube.lnk" "$INSTDIR\bin\datacube.cmd" "open" "$INSTDIR\datacube.ico" 0 SW_SHOWMINIMIZED
FunctionEnd

; --- Desinstalar (Configurações do Windows > Aplicativos) --------------------------------------------------------------------
Var DeleteData

Function un.onInit
  MessageBox MB_YESNOCANCEL|MB_ICONQUESTION "Also delete all Datacube data on this computer?$\r$\n$\r$\nYes: delete everything (workspaces, tables, users, files and backups).$\r$\nNo: keep the data, so a new installation can use it again." IDYES yes IDNO no
  Abort
  yes:
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "This deletes all Datacube data and cannot be undone." IDOK +2
    Abort
    StrCpy $DeleteData 1
    Return
  no:
    StrCpy $DeleteData 0
FunctionEnd

Section "Uninstall"
  System::Call 'Kernel32::SetEnvironmentVariable(t "DATACUBE_ROOT", t "$INSTDIR")i'
  ${If} $DeleteData == 1
    DetailPrint "Stopping Datacube and deleting its data..."
    nsExec::ExecToLog '"$INSTDIR\${NODE_REL}" "$INSTDIR\cli\datacube.mjs" uninstall --delete-data --confirm delete'
  ${Else}
    DetailPrint "Stopping Datacube..."
    nsExec::ExecToLog '"$INSTDIR\${NODE_REL}" "$INSTDIR\cli\datacube.mjs" uninstall --yes'
  ${EndIf}
  Pop $0
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "Datacube could not be stopped (is Docker Desktop running?). The program is removed anyway; its containers stay in Docker Desktop."
  ${EndIf}
  Delete "$SMPROGRAMS\Datacube.lnk"
  Delete "$SMPROGRAMS\Datacube CLI.lnk"
  Delete "$SMSTARTUP\Datacube.lnk"
  !insertmacro PathRemove
  DeleteRegKey HKCU "${UNINST_KEY}"
  ; Endereço datacube:// do botão "Update" (cli/src/installer/link.ts), também quando a CLI não conseguiu desinstalar.
  DeleteRegKey HKCU "Software\Classes\datacube"
  RMDir /r "$INSTDIR\link"
  RMDir /r "$INSTDIR\bin"
  RMDir /r "$INSTDIR\cli"
  RMDir /r "$INSTDIR\runtime"
  RMDir /r "$INSTDIR\releases"
  Delete "$INSTDIR\datacube.ico"
  Delete "$INSTDIR\state.json"
  Delete "$INSTDIR\Uninstall Datacube.exe"
  ${If} $DeleteData == 1
    RMDir /r "$INSTDIR"
  ${EndIf}
SectionEnd
