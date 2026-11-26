$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
Write-Host 'LabCompute UI: http://127.0.0.1:18746/'
python -m labcompute.preview
