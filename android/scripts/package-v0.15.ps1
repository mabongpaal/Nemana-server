$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$appRoot = Join-Path $projectRoot 'sojang-android'
$localServerRoot = Join-Path $projectRoot 'nemana-server'
$workerRoot = Join-Path $projectRoot 'outputs\Nemana-Cloudflare-Worker-GitHub'
$versionRoot = Join-Path $projectRoot 'outputs\Nemana-v0.15'
$apk = Join-Path $appRoot 'app\build\outputs\apk\debug\app-debug.apk'
if (-not (Test-Path $apk)) { throw 'Build the APK before packaging.' }
if (-not (Test-Path $workerRoot)) { throw 'Cloudflare Worker source is missing.' }
$fullRoot = [IO.Path]::GetFullPath($projectRoot)
$fullOutput = [IO.Path]::GetFullPath($versionRoot)
if (-not $fullOutput.StartsWith(($fullRoot + [IO.Path]::DirectorySeparatorChar), [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid output path.' }
if (Test-Path $versionRoot) { Remove-Item -LiteralPath $versionRoot -Recurse -Force }
New-Item -ItemType Directory -Path $versionRoot | Out-Null

$client = Join-Path $versionRoot 'Nemana-v0.15-Android-Client'
New-Item -ItemType Directory -Path $client | Out-Null
Copy-Item -LiteralPath $apk -Destination (Join-Path $client 'Nemana-v0.15-debug.apk')
Set-Content -LiteralPath (Join-Path $client 'README.txt') -Encoding UTF8 -Value @"
내마나 v0.15 Android 시험판

- Android 6.0 이상 기기에 APK를 설치해 실행합니다.
- 기본 검색 서버: https://nemana-server.mabongpaal.workers.dev
- 앱에 알라딘 TTB 키를 입력할 필요가 없습니다.
- 소장 정보는 기기 내부에 저장됩니다.
"@

$appItems = @('app\src', 'app\schemas', 'app\build.gradle.kts', 'gradle', 'gradlew', 'gradlew.bat', 'settings.gradle.kts', 'build.gradle.kts', 'gradle.properties', 'scripts', 'README.md', 'CHANGELOG_0.2.md', 'CHANGELOG_0.3.md', 'CHANGELOG_0.4.md', 'CHANGELOG_0.5.md', 'CHANGELOG_0.6.md', 'CHANGELOG_0.7.md', 'CHANGELOG_0.8.md', 'CHANGELOG_0.9.md', 'CHANGELOG_0.10.md', 'CHANGELOG_0.11.md', 'CHANGELOG_0.12.md', 'CHANGELOG_0.13.md', 'CHANGELOG_0.14.md', 'CHANGELOG_0.15.md', '.gitignore', 'LICENSE')
foreach ($kind in @('VSCode-Source', 'GitHub-Ready')) {
  $target = Join-Path $versionRoot ("Nemana-v0.15-" + $kind)
  $androidTarget = Join-Path $target 'android'
  New-Item -ItemType Directory -Path $androidTarget -Force | Out-Null
  foreach ($item in $appItems) {
    $source = Join-Path $appRoot $item
    if (Test-Path $source) { Copy-Item -LiteralPath $source -Destination $androidTarget -Recurse }
  }
  Copy-Item -LiteralPath $localServerRoot -Destination (Join-Path $target 'local-catalog-server') -Recurse
  Copy-Item -LiteralPath $workerRoot -Destination (Join-Path $target 'cloudflare-worker') -Recurse
}

Copy-Item -LiteralPath (Join-Path $projectRoot 'outputs\Nemana-v0.14\Nemana-v0.14-GitHub-Ready\LICENSE') -Destination (Join-Path $versionRoot 'Nemana-v0.15-GitHub-Ready\LICENSE')
Copy-Item -LiteralPath (Join-Path $projectRoot 'outputs\Nemana-v0.14\Nemana-v0.14-GitHub-Ready\PRIVACY.md') -Destination (Join-Path $versionRoot 'Nemana-v0.15-GitHub-Ready\PRIVACY.md')
Copy-Item -LiteralPath (Join-Path $projectRoot 'outputs\Nemana-v0.14\Nemana-v0.14-GitHub-Ready\MOBILE_UPLOAD.md') -Destination (Join-Path $versionRoot 'Nemana-v0.15-GitHub-Ready\MOBILE_UPLOAD.md')
Copy-Item -LiteralPath (Join-Path $projectRoot 'outputs\Nemana-v0.14\Nemana-v0.14-GitHub-Ready\docs') -Destination (Join-Path $versionRoot 'Nemana-v0.15-GitHub-Ready\docs') -Recurse
Set-Content -LiteralPath (Join-Path $versionRoot 'Nemana-v0.15-GitHub-Ready\.gitignore') -Encoding UTF8 -Value "**/build/`r`n**/.gradle/`r`n**/local.properties`r`n**/node_modules/`r`n**/.dev.vars*`r`n**/.env*`r`n*.jks`r`n*.keystore"
Set-Content -LiteralPath (Join-Path $versionRoot 'Nemana-v0.15-GitHub-Ready\README.md') -Encoding UTF8 -Value @"
# 내마나 v0.15

실물 만화·라이트노벨·출간 웹소설·아트워크·만화잡지를 시리즈/언어/판본/권수별로 관리하는 Android 앱입니다.

## 폴더

- ``android``: Kotlin/Jetpack Compose 앱
- ``cloudflare-worker``: 알라딘 TTB 키를 Secret으로 보관하는 공개 검색 중계 서버
- ``local-catalog-server``: 출처 검증형 로컬 카탈로그 시험 서버
- ``docs``: GitHub Pages 소개 페이지

앱의 기본 서버는 ``https://nemana-server.mabongpaal.workers.dev``입니다. 인증키는 저장소에 포함하지 않았습니다.

## Cloudflare 배포

Cloudflare에서 GitHub 저장소를 연결할 때 Root directory를 ``cloudflare-worker``로 설정하고 Deploy command를 ``npx wrangler deploy``로 지정합니다. 런타임 Secret ``ALADIN_TTB_KEY``는 Cloudflare 대시보드에서 별도로 등록합니다.
"@
Set-Content -LiteralPath (Join-Path $versionRoot 'Nemana-v0.15-VSCode-Source\VSCODE_START.md') -Encoding UTF8 -Value @"
# VS Code 실행

- Android: ``cd android`` 후 JDK 17·Android SDK 환경에서 ``.\gradlew.bat assembleDebug``
- Worker 로컬 시험: ``cd cloudflare-worker``, ``npm install``, ``npm run dev``
- 로컬 카탈로그: ``cd local-catalog-server``, ``node src/server.mjs``
"@

Get-ChildItem -LiteralPath $versionRoot -Directory | ForEach-Object {
  Compress-Archive -LiteralPath $_.FullName -DestinationPath ($_.FullName + '.zip') -CompressionLevel Optimal
}
Get-ChildItem -LiteralPath $versionRoot -Filter '*.zip' | Get-FileHash -Algorithm SHA256 | ForEach-Object {
  "{0}  {1}" -f $_.Hash, $_.Path.Substring($versionRoot.Length + 1)
} | Set-Content -LiteralPath (Join-Path $versionRoot 'SHA256.txt') -Encoding ASCII
Write-Output $versionRoot
