$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$appRoot = Join-Path $projectRoot 'sojang-android'
$versionRoot = Join-Path $projectRoot 'outputs\Nemana-v0.6'
$apk = Join-Path $appRoot 'app\build\outputs\apk\debug\app-debug.apk'
if (-not (Test-Path $apk)) { throw 'Build the APK before packaging.' }
$fullRoot = [IO.Path]::GetFullPath($projectRoot)
$fullOutput = [IO.Path]::GetFullPath($versionRoot)
if (-not $fullOutput.StartsWith(($fullRoot + [IO.Path]::DirectorySeparatorChar), [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid output path.' }
if (Test-Path $versionRoot) { Remove-Item -LiteralPath $versionRoot -Recurse -Force }
New-Item -ItemType Directory -Path $versionRoot | Out-Null
$client = Join-Path $versionRoot 'Nemana-v0.6-Android-Client'
New-Item -ItemType Directory -Path $client | Out-Null
Copy-Item -LiteralPath $apk -Destination (Join-Path $client 'Nemana-v0.6-debug.apk')
Set-Content -LiteralPath (Join-Path $client 'README.txt') -Encoding UTF8 -Value "Nemana native Android test client v0.6. Search results are grouped by series and ISBN is stored per volume."
$items = @('app\src', 'app\schemas', 'app\build.gradle.kts', 'gradle', 'gradlew', 'gradlew.bat', 'settings.gradle.kts', 'build.gradle.kts', 'gradle.properties', 'scripts', 'README.md', 'CHANGELOG_0.2.md', 'CHANGELOG_0.3.md', 'CHANGELOG_0.4.md', 'CHANGELOG_0.5.md', 'CHANGELOG_0.6.md', '.gitignore', 'LICENSE')
foreach ($kind in @('VSCode-Source', 'GitHub-Ready')) {
  $target = Join-Path $versionRoot ("Nemana-v0.6-" + $kind)
  New-Item -ItemType Directory -Path $target | Out-Null
  foreach ($item in $items) { $source = Join-Path $appRoot $item; if (Test-Path $source) { Copy-Item -LiteralPath $source -Destination $target -Recurse } }
}
Set-Content -LiteralPath (Join-Path $versionRoot 'Nemana-v0.6-VSCode-Source\VSCODE_START.md') -Encoding UTF8 -Value "# VS Code`r`n`r`nInstall JDK 17 and Android SDK 36, set JAVA_HOME and ANDROID_SDK_ROOT, then run ``.\gradlew.bat assembleDebug``."
Get-ChildItem -LiteralPath $versionRoot -Directory | ForEach-Object { Compress-Archive -LiteralPath $_.FullName -DestinationPath ($_.FullName + '.zip') -CompressionLevel Optimal }
Get-ChildItem -LiteralPath $versionRoot -Filter '*.zip' | Get-FileHash -Algorithm SHA256 | ForEach-Object { "{0}  {1}" -f $_.Hash, $_.Path.Substring($versionRoot.Length + 1) } | Set-Content -LiteralPath (Join-Path $versionRoot 'SHA256.txt') -Encoding ASCII
Write-Output $versionRoot
