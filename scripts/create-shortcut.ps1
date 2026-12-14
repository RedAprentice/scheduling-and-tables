param([Parameter(Mandatory)][string]$Destination)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Destination -PathType Container)) {
    throw "Destination folder does not exist: $Destination"
}
$repo = Split-Path -Parent $PSScriptRoot
$path = Join-Path (Resolve-Path -LiteralPath $Destination) 'Task Board.lnk'
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
$shortcut.TargetPath = (Get-Command node.exe).Source
$shortcut.Arguments = '"' + (Join-Path $repo 'launcher.js') + '"'
$shortcut.WorkingDirectory = $repo
$shortcut.WindowStyle = 7
$shortcut.Description = 'Task Board'
$shortcut.Save()
Write-Output $path
