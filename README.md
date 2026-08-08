# 내마나 Cloudflare Worker v2.0

내마나 Android 앱의 알라딘 도서 검색, 시리즈 교정, Google 로그인과 서재 동기화를 제공하는 Worker입니다. 런타임 검색 결과나 ISBN은 하드코딩하지 않습니다.

## 데이터 정책

- 최초 검색과 ISBN·표지·서지의 최종 확인은 알라딘 TTB만 사용합니다.
- 시리즈 상세에서는 제목·저자·출판사 문맥을 유지하며 여러 검색 변형을 조회하고, 발견한 ISBN을 ItemLookup으로 다시 검증합니다.
- 나무위키는 관리자가 발매 권수와 작품 계보 후보를 확인하는 보조 출처입니다. 문서 본문과 이미지는 저장하거나 앱에 전달하지 않습니다.
- 원본 출판사명에 `(주)`, `㈜`, `주식회사`, `(유)`, `유한회사`가 붙은 상품 판본은 이름만 정리해 합치지 않고 레코드 전체를 제외합니다.
- 박스 세트, 퍼즐, 컬러링북, 굿즈 단품·동봉판은 카테고리와 제목 문맥 규칙으로 제외합니다. 정상 도서는 나무위키에 없다는 이유만으로 자동 제외하지 않고 `unlisted-review`로 둡니다.
- 원작과 공식 스핀오프는 같은 프랜차이즈로 연결할 수 있지만 각각 별도 시리즈를 유지합니다.

## API

- `GET /health`
- `GET /v1/books/search?q=검색어&page=1&type=Title`
- `GET /v1/books/series?q=시리즈명&page=1&type=Title`
- `GET /v1/books/isbn?isbn=9790000000000`
- `POST /v1/auth/google`
- `GET /v1/profile`
- `PUT /v1/profile/library`
- `DELETE /v1/profile`
- `POST /v1/admin/series-source`
- `POST /v1/admin/franchise-source`

검색 유형은 `Keyword`, `Title`, `Author`, `Publisher`만 허용합니다. 비밀 키는 앱 응답에 포함하지 않습니다.

## Cloudflare 설정

GitHub 저장소를 Worker에 연결한 뒤 Production branch는 `main`, Deploy command는 `npx wrangler deploy`로 설정합니다. Build command와 Root directory는 비워둡니다.

Secrets:

- `ALADIN_TTB_KEY`
- `GOOGLE_WEB_CLIENT_ID`
- `NEMANA_SESSION_SECRET`
- `NEMANA_ADMIN_SECRET`

D1 데이터베이스 `nemana-profiles`를 만들고 binding 이름을 `DB`로 지정합니다. `wrangler.jsonc`의 `database_id`를 실제 ID로 바꾼 다음 다음 명령을 실행합니다.

```bash
npx wrangler d1 migrations apply nemana-profiles --remote
```

이번 버전에는 `migrations/0006_franchise_works.sql`까지 적용되어야 합니다.

## 관리자 확인 흐름

발매 권수 미리보기:

```http
POST /v1/admin/series-source
X-Nemana-Admin-Secret: <NEMANA_ADMIN_SECRET>
Content-Type: application/json

{"seriesTitle":"시리즈명","url":"https://namu.wiki/w/..."}
```

응답의 `observedVolumes`를 사람이 확인한 뒤 동일 요청에 `confirmedLatestVolume`을 넣어 확정합니다.

작품 계보 미리보기:

```http
POST /v1/admin/franchise-source
X-Nemana-Admin-Secret: <NEMANA_ADMIN_SECRET>
Content-Type: application/json

{"franchiseTitle":"작품군 이름","url":"https://namu.wiki/w/..."}
```

후보를 확인한 뒤 `confirmedWorks`에 `title`, `type`, `aliases`를 전달합니다. 허용되는 type은 `original-manga`, `spin-off-manga`, `spin-off-novel`, `anthology`, `other-book`입니다. 이는 작품 단위의 일반 규칙이며 특정 작품 검색 결과를 코드에 고정하지 않습니다.

## 배포 확인

`https://nemana-server.mabongpaal.workers.dev/health`에서 다음 상태를 확인합니다.

```json
{"ok":true,"service":"nemana-api","version":"2.0.0","profiles":true,"catalog":true,"aladin":true,"releaseHints":true,"franchiseGraph":true}
```

## 로컬 테스트

```bash
npm install
copy .dev.vars.example .dev.vars
npm test
npm run dev
```

실제 키와 `.dev.vars`는 커밋하지 마세요.
