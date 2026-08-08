# 내마나 Cloudflare Worker

내마나 Android 앱의 도서 검색과 Google 로그인 사용자 프로필·서재 동기화를 제공하는 Worker입니다. 모든 서지 검색과 표지는 알라딘 TTB를 사용하며, 확인한 ISBN 카탈로그는 Cloudflare D1에 누적합니다.

## 제공 API

- `GET /health`
- `GET /v1/books/search?q=원피스&page=1&type=Keyword`
- `GET /v1/books/series?q=원피스&page=1&type=Title`
- `GET /v1/books/isbn?isbn=9790000000000`
- `POST /v1/auth/google`
- `GET /v1/profile`
- `PUT /v1/profile/library`
- `DELETE /v1/profile`
- `POST /v1/admin/series-source`

검색 유형 `type`은 `Keyword`, `Title`, `Author`, `Publisher`만 허용됩니다. 키는 모두 Worker에만 저장되며 Android 앱으로 전달되지 않습니다.

## GitHub에서 Cloudflare에 연결

1. 이 폴더 안의 파일들을 새 GitHub 저장소의 최상위 경로에 업로드합니다.
2. Cloudflare 대시보드에서 **Workers & Pages → Create application → Import a repository**를 선택합니다.
3. GitHub 계정을 연결하고 이 저장소를 선택합니다.
4. Production branch는 `main`, Deploy command는 `npx wrangler deploy`를 사용합니다. Build command와 Root directory는 비워둡니다.
5. Worker 이름은 `nemana-api`로 지정합니다. 다른 이름을 사용하면 `wrangler.jsonc`의 `name`도 같은 값으로 바꿉니다.
6. 저장하고 배포합니다.

## TTB 키 등록

Cloudflare의 **Worker → Settings → Variables and Secrets → Add**에서 다음 런타임 Secret을 추가합니다.

- `ALADIN_TTB_KEY`: 발급받은 알라딘 TTB 키(초기 검색 및 표지용, 필수)
- `NEMANA_ADMIN_SECRET`: 발매 현황 출처 등록 전용의 별도 긴 무작위 Secret

이 키를 GitHub, `wrangler.jsonc`, 앱 소스, README 또는 이슈에 입력하지 마세요. Cloudflare의 Build variables가 아니라 Worker 런타임의 **Variables and Secrets**에 등록해야 합니다.

## Google 로그인과 D1 설정

1. Cloudflare D1에서 `nemana-profiles` 데이터베이스를 생성합니다.
2. Worker의 Bindings에서 D1 database를 추가하고 변수 이름을 `DB`로 지정합니다.
   GitHub 자동 배포를 사용한다면 `wrangler.d1.example.jsonc`의 `database_id`를 실제 D1 ID로 바꾼 뒤 `wrangler.jsonc`로 사용해야 배포 때 바인딩이 유지됩니다.
3. `npx wrangler d1 migrations apply nemana-profiles --remote`로 `migrations/0001_profiles.sql`부터 `0005_series_sources.sql`까지 적용합니다.
4. Google Auth Platform에서 웹 애플리케이션 OAuth 클라이언트를 만들고 그 클라이언트 ID를 Worker 변수 `GOOGLE_WEB_CLIENT_ID`로 등록합니다.
5. 충분히 긴 무작위 문자열을 Worker Secret `NEMANA_SESSION_SECRET`로 등록합니다.

Android 앱도 동일한 웹 클라이언트 ID를 `GOOGLE_WEB_CLIENT_ID` Gradle 속성으로 받아야 합니다. 클라이언트 보안 비밀은 앱에 넣지 않습니다.

## 배포 확인

```text
https://nemana-api.<내-workers.dev-서브도메인>.workers.dev/health
```

정상 응답 예시:

```json
{"ok":true,"service":"nemana-api","version":"1.14.0","profiles":true,"catalog":true,"aladin":true,"releaseHints":true}
```

검색 예시:

```text
https://nemana-api.<내-workers.dev-서브도메인>.workers.dev/v1/books/search?q=원피스
```

## 발매 현황 힌트 등록

나무위키 문서는 관리자 요청으로만 단건 확인합니다. 서버는 문서 본문과 이미지를 저장하지 않고 발매 문맥 주변의 권수 숫자 후보만 반환합니다. 먼저 미리보기를 요청합니다.

```http
POST /v1/admin/series-source
X-Nemana-Admin-Secret: <NEMANA_ADMIN_SECRET>
Content-Type: application/json

{"seriesTitle":"아르테","url":"https://namu.wiki/w/..."}
```

응답의 `observedVolumes`를 사람이 확인한 뒤 동일 요청에 `confirmedLatestVolume`을 추가해야 D1에 확정 저장됩니다.

```json
{"seriesTitle":"아르테","url":"https://namu.wiki/w/...","confirmedLatestVolume":21}
```

허용 대상은 정확히 `https://namu.wiki/w/` 아래 문서뿐입니다. 리디렉션, 다른 호스트, 1.5 MB를 넘는 응답은 거부합니다. 확정된 최신권 숫자는 알라딘 권별 검색 범위를 넓히는 힌트로만 사용하며 ISBN·서지·표지는 알라딘 ItemLookup 검증을 통과해야 합니다.

## 로컬 시험

Node.js 20 이상에서 실행합니다.

```bash
npm install
copy .dev.vars.example .dev.vars
npm run dev
```

`.dev.vars`에 실제 키를 입력하되 커밋하지 마세요.

## 주의사항

- 초기 검색은 알라딘 제목·작가 검색만 사용합니다.
- 시리즈 상세는 제목·키워드와 `N`, `N권`, `제N권` 변형을 조회하고, 발견한 ISBN을 알라딘 ItemLookup으로 재검증합니다.
- 표지는 항상 알라딘 응답만 사용하고 검증된 ISBN 매핑은 D1에 누적합니다.
- 나무위키에서 표지·본문을 복사하거나 핫링크하지 않습니다. 관리자가 확인한 최신 발매 권수만 후보 힌트로 저장합니다.
- 제목 반복 빈도와 권수 표기를 이용해 시리즈·권수·소제목을 분류하며, ISBN별 판정은 D1 카탈로그에 누적합니다.
- 실제 운영 시 Cloudflare Rate Limiting 또는 별도 접근 제어를 추가하는 것을 권장합니다.
- 알라딘 OpenAPI 이용약관과 일일 호출 한도를 준수해야 합니다.
