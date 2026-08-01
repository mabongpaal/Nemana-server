$ErrorActionPreference = 'Stop'
$sdk = 'C:\Android\SojangSdk'
$avd = 'C:\Android\SojangAvd'
$emulator = Join-Path $sdk 'emulator\emulator.exe'
if (-not (Test-Path $emulator)) { throw 'Android Emulator is not installed.' }
$env:ANDROID_SDK_ROOT = $sdk
$env:ANDROID_AVD_HOME = $avd
Start-Process -FilePath $emulator -ArgumentList @('-avd', 'Sojang_API_36', '-gpu', 'angle_indirect', '-no-metrics')
Write-Output 'Started Sojang_API_36.'
