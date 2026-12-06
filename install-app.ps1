# Makes Ultron an app: a Desktop icon, plus starting automatically when you sign in to Windows.
# Run once from the project folder:   powershell -ExecutionPolicy Bypass -File .\install-app.ps1
# Skip the automatic start with:       ... -File .\install-app.ps1 -NoAutoStart
# Undo:                                 ... -File .\install-app.ps1 -Remove
param([switch]$NoAutoStart, [switch]$Remove)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$desktop = [Environment]::GetFolderPath('Desktop')
$startup = [Environment]::GetFolderPath('Startup')

if ($Remove) {
  Remove-Item (Join-Path $desktop 'Ultron.lnk'), (Join-Path $startup 'Ultron.lnk') -ErrorAction SilentlyContinue
  Write-Host 'Removed the Ultron shortcuts.'
  exit
}

$py = Join-Path $root '.venv-voice\Scripts\python.exe'
$pyw = Join-Path $root '.venv-voice\Scripts\pythonw.exe'
if (-not (Test-Path $pyw)) { throw 'The voice setup is missing (.venv-voice). Set it up first.' }
if (-not (Test-Path (Join-Path $root 'voice\sample.wav'))) { Write-Warning 'voice\sample.wav is missing; replies will use the Windows voice.' }

Write-Host 'Installing the tray icon packages...'
& $py -m pip install --quiet pystray pillow faster-whisper sounddevice
if ($LASTEXITCODE) { throw 'pip install failed' }

Write-Host 'Installing the chat server packages...'
Push-Location $root; npm install --silent; Pop-Location

$ico = Join-Path $root 'voice\ultron.ico'
& $py (Join-Path $root 'voice\icon.py') $ico

$shell = New-Object -ComObject WScript.Shell
$targets = @($desktop)
if (-not $NoAutoStart) { $targets += $startup }
foreach ($dir in $targets) {
  $lnk = $shell.CreateShortcut((Join-Path $dir 'Ultron.lnk'))
  $lnk.TargetPath = $pyw
  $lnk.Arguments = '"' + (Join-Path $root 'voice\ultron_app.py') + '"'
  $lnk.WorkingDirectory = $root
  $lnk.IconLocation = $ico
  $lnk.Description = 'Ultron voice assistant'
  $lnk.Save()
}
Write-Host ''
Write-Host 'Done. Double-click Ultron on your Desktop to start it.'
if (-not $NoAutoStart) { Write-Host 'It will also start by itself when you sign in to Windows.' }
