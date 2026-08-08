# 내마나 Cloudflare Worker

내마나 Android 앱의 도서 검색과 Google 로그인 사용자 프로필·서재 동기화를 제공하는 Worker입니다. 초기 검색은 알라딘 TTB만 사용하고, 시리즈 상세에서 알라딘과 국립중앙도서관 서지를 교차검증합니다. 프로필과 검증 카탈로그는 Cloudflare D1에 저장합니다.

## 제공 API

- `GET /health`
- `GET /v1/books/search?q=원피스&page=1&type=Keyword`
- `GET /v1/books/series?q=원피스&page=1&type=Title`
- `GET /v1/books/isbn?isbn=9790000000000`
- `POST /v1/auth/google`
- `GET /v1/profile`
- `PUT /v1/profile/library`
- `DELETE /v1/profile`

검색 유형 `type`은 `Keyword`, `Title`, `Author`, `Publisher`만 허용됩니다. 키는 모두 Worker에만 저장되며 Android 앱으로 전달되지 않습니다.

## GitHub에서 Cloudflare에 연결

1. 이 폴더 안의 파일들을 새 GitHub 저장소의 최상위 경로에 업로드합니다.
2. Cloudflare 대시보드에서 **Workers & Pages → Create application → Import a repository**를 선택합니다.
3. GitHub 계정을 연결하고 이 저장소를 선택합니다.
4. Production branch는 `main`, Deploy command는 `npx wrangler deploy`를 사용합니다. Build command와 Root directory는 비워둡니다.
5. Worker 이름은 `nemana-api`로 지정합니다. 다른 이름을 사용하면 `wrangler.jsonc`의 `name`도 같은 값으로 바꿉니다.
6. 저장하고 배포합니다.

## 국립중앙도서관·TTB 키 등록

Cloudflare의 **Worker → Settings → Variables and Secrets → Add**에서 다음 런타임 Secret을 추가합니다.

- `NLK_API_KEY`: 발급받은 국립중앙도서관 Open API 인증키
- `ALADIN_TTB_KEY`: 발급받은 알라딘 TTB 키(초기 검색 및 표지용, 필수)

이 키를 GitHub, `wrangler.jsonc`, 앱 소스, README 또는 이슈에 입력하지 마세요. Cloudflare의 Build variables가 아니라 Worker 런타임의 **Variables and Secrets**에 등록해야 합니다.

## Google 로그인과 D1 설정

1. Cloudflare D1에서 `nemana-profiles` 데이터베이스를 생성합니다.
2. Worker의 Bindings에서 D1 database를 추가하고 변수 이름을 `DB`로 지정합니다.
   GitHub 자동 배포를 사용한다면 `wrangler.d1.example.jsonc`의 `database_id`를 실제 D1 ID로 바꾼 뒤 `wrangler.jsonc`로 사용해야 배포 때 바인딩이 유지됩니다.
3. `npx wrangler d1 migrations apply nemana-profiles --remote`로 `migrations/0001_profiles.sql`, `0002_catalog.sql`, `0003_verification.sql`을 적용합니다.
4. Google Auth Platform에서 웹 애플리케이션 OAuth 클라이언트를 만들고 그 클라이언트 ID를 Worker 변수 `GOOGLE_WEB_CLIENT_ID`로 등록합니다.
5. 충분히 긴 무작위 문자열을 Worker Secret `NEMANA_SESSION_SECRET`로 등록합니다.

Android 앱도 동일한 웹 클라이언트 ID를 `GOOGLE_WEB_CLIENT_ID` Gradle 속성으로 받아야 합니다. 클라이언트 보안 비밀은 앱에 넣지 않습니다.

## 배포 확인

```text
https://nemana-api.<내-workers.dev-서브도메인>.workers.dev/health
```

정상 응답 예시:

```json
{"ok":true,"service":"nemana-api","version":"1.12.0","profiles":true,"catalog":true,"nationalLibrary":true,"aladin":true}
```

검색 예시:

```text
https://nemana-api.<내-workers.dev-서브도메인>.workers.dev/v1/books/search?q=원피스
```

## 로컬 시험

Node.js 20 이상에서 실행합니다.

```bash
npm install
copy .dev.vars.example .dev.vars
npm run dev
```

`.dev.vars`에 실제 키를 입력하되 커밋하지 마세요.

## 주의사항

- 초기 검색과 ISBN 검색은 알라딘만 사용합니다. 국립중앙도서관은 시리즈 상세 교차검증에서만 호출합니다.
- 시리즈명·저자·출판사·권수가 일치하면 교차검증 완료로 저장하고, 표지는 항상 알라딘 URL만 사용합니다.
- 제목 반복 빈도와 권수 표기를 이용해 시리즈·권수·소제목을 분류하며, ISBN별 판정은 D1 카탈로그에 누적합니다.
- 실제 운영 시 Cloudflare Rate Limiting 또는 별도 접근 제어를 추가하는 것을 권장합니다.
- 알라딘 OpenAPI 이용약관과 일일 호출 한도를 준수해야 합니다.
