$ErrorActionPreference = 'Stop'
$workspace = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$adb = 'C:\Android\SojangSdk\platform-tools\adb.exe'
$apk = Join-Path $workspace 'sojang-android\app\build\outputs\apk\debug\app-debug.apk'
if (-not (Test-Path $adb)) { throw 'adb is not installed.' }
if (-not (Test-Path $apk)) { throw 'Build the debug APK first.' }
& $adb wait-for-device
& $adb install -r $apk
if ($LASTEXITCODE -ne 0) { throw 'APK installation failed.' }
& $adb shell am start -n 'kr.sojang.collection/.MainActivity'
