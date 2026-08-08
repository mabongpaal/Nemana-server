# 내마나 서버 2.0

- 출처·저자·출판사 정규화 정책을 `src/source-policy.js`로 분리했습니다.
- 법인 부가칭이 붙은 출판사 판본은 정규화 병합하지 않고 제외합니다.
- 나무위키 작품 계보를 관리자 확인 후 D1에 저장하는 API를 추가했습니다.
- 검색 결과에 `confirmed-work`, `confirmed-spin-off`, `unlisted-review` 분류를 제공합니다.
- 원작과 파생작은 프랜차이즈 관계만 연결하고 서로 다른 시리즈로 유지합니다.
- D1 migration `0006_franchise_works.sql`을 추가했습니다.
- 테스트 전용 fixture 외에는 작품명·ISBN·검색 결과를 하드코딩하지 않습니다.
