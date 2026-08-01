$ErrorActionPreference = 'Stop'
$version = if ($env:NEMANA_PACKAGE_VERSION) { $env:NEMANA_PACKAGE_VERSION } else { '0.16' }
$projectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$appRoot = Join-Path $projectRoot 'sojang-android'
$localServerRoot = Join-Path $projectRoot 'nemana-server'
$workerRoot = Join-Path $projectRoot 'outputs\Nemana-Cloudflare-Worker-GitHub'
$versionRoot = Join-Path $projectRoot ("outputs\Nemana-v" + $version)
$apk = Join-Path $appRoot 'app\build\outputs\apk\debug\app-debug.apk'
$aab = Join-Path $appRoot 'app\build\outputs\bundle\release\app-release.aab'
$universalApk = Join-Path $appRoot 'app\build\outputs\apk\release\app-release-universal.apk'
if (-not (Test-Path $apk)) { throw 'Build the APK before packaging.' }
if (-not (Test-Path $workerRoot)) { throw 'Cloudflare Worker source is missing.' }
$fullRoot = [IO.Path]::GetFullPath($projectRoot)
$fullOutput = [IO.Path]::GetFullPath($versionRoot)
if (-not $fullOutput.StartsWith(($fullRoot + [IO.Path]::DirectorySeparatorChar), [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid output path.' }
if (Test-Path $versionRoot) { Remove-Item -LiteralPath $versionRoot -Recurse -Force }
New-Item -ItemType Directory -Path $versionRoot | Out-Null

$client = Join-Path $versionRoot ("Nemana-v" + $version + "-Android-Client")
New-Item -ItemType Directory -Path $client | Out-Null
Copy-Item -LiteralPath $apk -Destination (Join-Path $client ("Nemana-v" + $version + "-debug.apk"))
if (Test-Path $aab) { Copy-Item -LiteralPath $aab -Destination (Join-Path $client ("Nemana-v" + $version + "-release.aab")) }
if (Test-Path $universalApk) { Copy-Item -LiteralPath $universalApk -Destination (Join-Path $client 'nemana.apk') }
Set-Content -LiteralPath (Join-Path $client 'README.txt') -Encoding UTF8 -Value @"
내마나 v$version Android 시험판

- Android 6.0 이상에 APK를 설치합니다.
- ``release.aab``는 Google Play Console 내부 테스트 업로드용입니다.
- 공개 내마나 서버에 자동 연결되며 별도 설정이나 API 키 입력이 없습니다.
- 검색 결과를 누르면 시리즈로 이동하고 숫자 보기에서 소장 여부를 변경합니다.
"@

$rootItems = @('gradle', 'gradlew', 'gradlew.bat', 'settings.gradle.kts', 'build.gradle.kts', 'gradle.properties', 'scripts', 'design', 'README.md', '.gitignore', 'LICENSE')
foreach ($kind in @('VSCode-Source', 'GitHub-Ready')) {
  $target = Join-Path $versionRoot ("Nemana-v" + $version + "-" + $kind)
  $androidTarget = Join-Path $target 'android'
  $androidAppTarget = Join-Path $androidTarget 'app'
  New-Item -ItemType Directory -Path $androidAppTarget -Force | Out-Null
  foreach ($item in $rootItems) {
    $source = Join-Path $appRoot $item
    if (Test-Path $source) { Copy-Item -LiteralPath $source -Destination $androidTarget -Recurse }
  }
  Copy-Item -LiteralPath (Join-Path $appRoot 'app\src') -Destination $androidAppTarget -Recurse
  Copy-Item -LiteralPath (Join-Path $appRoot 'app\schemas') -Destination $androidAppTarget -Recurse
  Copy-Item -LiteralPath (Join-Path $appRoot 'app\build.gradle.kts') -Destination $androidAppTarget
  Get-ChildItem -LiteralPath $appRoot -Filter 'CHANGELOG_*.md' -File | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $androidTarget }
  Copy-Item -LiteralPath $localServerRoot -Destination (Join-Path $target 'local-catalog-server') -Recurse
  Copy-Item -LiteralPath $workerRoot -Destination (Join-Path $target 'cloudflare-worker') -Recurse
}

$github = Join-Path $versionRoot ("Nemana-v" + $version + "-GitHub-Ready")
$v014Github = Join-Path $projectRoot 'outputs\Nemana-v0.14\Nemana-v0.14-GitHub-Ready'
foreach ($item in @('LICENSE', 'PRIVACY.md', 'MOBILE_UPLOAD.md', 'docs')) {
  $source = Join-Path $v014Github $item
  if (Test-Path $source) { Copy-Item -LiteralPath $source -Destination $github -Recurse }
}
Set-Content -LiteralPath (Join-Path $github '.gitignore') -Encoding UTF8 -Value "**/build/`r`n**/.gradle/`r`n**/local.properties`r`n**/node_modules/`r`n**/.dev.vars*`r`n**/.env*`r`n*.jks`r`n*.keystore"
Set-Content -LiteralPath (Join-Path $github 'README.md') -Encoding UTF8 -Value @"
# 내마나 v$version

실물 만화·라이트노벨·출간 웹소설·아트워크·만화잡지를 시리즈·언어·판본·권수별로 관리하는 Android 앱입니다.

- ``android``: Kotlin/Jetpack Compose 앱
- ``cloudflare-worker``: 알라딘 OpenAPI 중계 서버
- ``local-catalog-server``: 출처 검증형 로컬 카탈로그 시험 서버
- ``docs``: GitHub Pages 소개 페이지

앱은 ``https://nemana-server.mabongpaal.workers.dev``를 고정 사용합니다. 인증키는 저장소에 포함하지 않습니다.

Cloudflare Git 연결 시 Root directory는 ``cloudflare-worker``, Deploy command는 ``npx wrangler deploy``입니다. ``ALADIN_TTB_KEY``는 Cloudflare 런타임 Secret으로 등록합니다.
"@

$vscode = Join-Path $versionRoot ("Nemana-v" + $version + "-VSCode-Source")
Set-Content -LiteralPath (Join-Path $vscode 'VSCODE_START.md') -Encoding UTF8 -Value @"
# VS Code 실행

- Android: ``cd android`` 후 JDK 17·Android SDK 환경에서 ``.\gradlew.bat assembleDebug``
- Worker: ``cd cloudflare-worker``, ``npm install``, ``npm run dev``
- 로컬 카탈로그: ``cd local-catalog-server``, ``node src/server.mjs``
"@

Get-ChildItem -LiteralPath $versionRoot -Directory | ForEach-Object {
  Compress-Archive -LiteralPath $_.FullName -DestinationPath ($_.FullName + '.zip') -CompressionLevel Optimal
}
Get-ChildItem -LiteralPath $versionRoot -Filter '*.zip' | Get-FileHash -Algorithm SHA256 | ForEach-Object {
  "{0}  {1}" -f $_.Hash, $_.Path.Substring($versionRoot.Length + 1)
} | Set-Content -LiteralPath (Join-Path $versionRoot 'SHA256.txt') -Encoding ASCII
Write-Output $versionRoot
