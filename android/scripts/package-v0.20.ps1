$ErrorActionPreference = 'Stop'
$env:NEMANA_PACKAGE_VERSION = '0.20'
try {
  & (Join-Path $PSScriptRoot 'package-v0.16.ps1')
} finally {
  Remove-Item Env:NEMANA_PACKAGE_VERSION -ErrorAction SilentlyContinue
}
