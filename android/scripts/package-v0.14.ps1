$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$appRoot = Join-Path $projectRoot 'sojang-android'
$serverRoot = Join-Path $projectRoot 'nemana-server'
$versionRoot = Join-Path $projectRoot 'outputs\Nemana-v0.14'
$apk = Join-Path $appRoot 'app\build\outputs\apk\debug\app-debug.apk'
if (-not (Test-Path $apk)) { throw 'Build the APK before packaging.' }
$fullRoot = [IO.Path]::GetFullPath($projectRoot)
$fullOutput = [IO.Path]::GetFullPath($versionRoot)
if (-not $fullOutput.StartsWith(($fullRoot + [IO.Path]::DirectorySeparatorChar), [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid output path.' }
if (Test-Path $versionRoot) { Remove-Item -LiteralPath $versionRoot -Recurse -Force }
New-Item -ItemType Directory -Path $versionRoot | Out-Null
$client = Join-Path $versionRoot 'Nemana-v0.14-Android-Client'
New-Item -ItemType Directory -Path $client | Out-Null
Copy-Item -LiteralPath $apk -Destination (Join-Path $client 'Nemana-v0.14-debug.apk')
Copy-Item -LiteralPath $serverRoot -Destination (Join-Path $client 'Local-Catalog-Server') -Recurse
Set-Content -LiteralPath (Join-Path $client 'README.txt') -Encoding UTF8 -Value "내마나 v0.14 테스트판`r`n1. Node.js 24 이상이 설치된 PC에서 Local-Catalog-Server\start-server.cmd 실행`r`n2. Android 6.0 이상에 APK 설치`r`n3. 에뮬레이터 서버 주소는 http://10.0.2.2:8787"
$appItems = @('app\src', 'app\schemas', 'app\build.gradle.kts', 'gradle', 'gradlew', 'gradlew.bat', 'settings.gradle.kts', 'build.gradle.kts', 'gradle.properties', 'scripts', 'README.md', 'CHANGELOG_0.2.md', 'CHANGELOG_0.3.md', 'CHANGELOG_0.4.md', 'CHANGELOG_0.5.md', 'CHANGELOG_0.6.md', 'CHANGELOG_0.7.md', 'CHANGELOG_0.8.md', 'CHANGELOG_0.9.md', 'CHANGELOG_0.10.md', 'CHANGELOG_0.11.md', 'CHANGELOG_0.12.md', 'CHANGELOG_0.13.md', 'CHANGELOG_0.14.md', '.gitignore', 'LICENSE')
foreach ($kind in @('VSCode-Source', 'GitHub-Ready')) {
  $target = Join-Path $versionRoot ("Nemana-v0.14-" + $kind)
  $androidTarget = Join-Path $target 'android'
  $serverTarget = Join-Path $target 'server'
  New-Item -ItemType Directory -Path $androidTarget -Force | Out-Null
  foreach ($item in $appItems) { $source = Join-Path $appRoot $item; if (Test-Path $source) { Copy-Item -LiteralPath $source -Destination $androidTarget -Recurse } }
  Copy-Item -LiteralPath $serverRoot -Destination $serverTarget -Recurse
}
Set-Content -LiteralPath (Join-Path $versionRoot 'Nemana-v0.14-VSCode-Source\VSCODE_START.md') -Encoding UTF8 -Value "# VS Code`r`n`r`n- 서버: ``cd server`` 후 ``node src/server.mjs```r`n- Android: ``cd android`` 후 JDK 17과 Android SDK 36 환경에서 ``.\gradlew.bat assembleDebug``"
Get-ChildItem -LiteralPath $versionRoot -Directory | ForEach-Object { Compress-Archive -LiteralPath $_.FullName -DestinationPath ($_.FullName + '.zip') -CompressionLevel Optimal }
Get-ChildItem -LiteralPath $versionRoot -Filter '*.zip' | Get-FileHash -Algorithm SHA256 | ForEach-Object { "{0}  {1}" -f $_.Hash, $_.Path.Substring($versionRoot.Length + 1) } | Set-Content -LiteralPath (Join-Path $versionRoot 'SHA256.txt') -Encoding ASCII
Write-Output $versionRoot
