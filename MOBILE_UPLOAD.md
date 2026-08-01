# 모바일에서 GitHub에 올리기

## 권장 방법

1. 휴대전화 파일 앱에서 `Nemana-GitHub-Mobile-v0.14.zip`을 압축 해제합니다.
2. GitHub 앱 또는 모바일 브라우저에서 새 공개 저장소 `nemana`를 만듭니다.
3. 저장소의 `Add file → Upload files`를 선택합니다.
4. 압축을 푼 폴더 안의 파일과 `android`, `server`, `docs` 폴더를 업로드합니다.
5. 커밋 메시지에 `Initial public test release`를 입력하고 커밋합니다.

GitHub 모바일 웹에서 폴더 업로드가 불편하면 PC의 GitHub Desktop이나 Git 명령을 사용하는 편이 빠릅니다. ZIP 파일 하나만 저장소에 올리면 GitHub Pages와 소스 탐색이 작동하지 않으므로 압축을 해제한 파일을 올리세요.

## 프로젝트 소개 페이지 켜기

1. 저장소 `Settings → Pages`로 이동합니다.
2. `Deploy from a branch`를 선택합니다.
3. Branch는 `main`, 폴더는 `/docs`를 선택하고 저장합니다.
4. 잠시 뒤 표시되는 `https://사용자명.github.io/nemana/` 주소를 확인합니다.

이 GitHub Pages 주소를 알라딘 OpenAPI 사용 URL로 등록할 수 있습니다.

## 공개 전 확인

- TTB 키를 파일에 적지 않습니다.
- `local.properties`, `.env`, 키스토어 파일을 올리지 않습니다.
- README의 문의 항목에 공개 가능한 연락 방법을 추가합니다.
