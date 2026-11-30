# 아프로스미디어 홈페이지

- `index.html` 홈페이지 본체. 로고와 소개 이미지가 파일 안에 들어 있어 이 파일 하나만 올려도 동작합니다
- `books.json` 도서 목록(한글 + 영문). 홈페이지가 이 파일을 읽어 표시합니다
- `scripts/update-books.mjs` 예스24 Open API에서 새 책과 절판·품절 상태를 받아 `books.json`을 갱신하고, 영문이 비어 있는 책을 자동 번역
- `.github/workflows/update-books.yml` 위 스크립트를 매일 한 번 자동 실행
- `build/` 디자인 원본(`template.html`)과 `index.html`을 다시 만드는 `build.py`. 디자인이나 고정 문구, 로고(`img/`)를 바꿨을 때만 `python3 build/build.py`를 실행합니다
- `CNAME` GitHub Pages에 연결할 도메인 (www.aphrosmedia.com)

## GitHub 저장소 Secrets
- `YES24_API_KEY` (필수) 예스24 개발자센터(developers.yes24.com)에서 발급한 API Key
- `ANTHROPIC_API_KEY` (선택) 새 책의 제목·저자·책소개를 영문으로 자동 번역할 때 사용. 없으면 새 책은 한글만 표시됩니다

## 새 책이 자동으로 추가된 뒤 손볼 수 있는 것
`books.json`에서 해당 책의 `lead`(한 줄 소개), `desc`(책소개), `yes`(예스24 상품 번호), `kyobo`(교보문고 상품 번호),
영문 `title_en`, `author_en`, `lead_en`, `desc_en`을 고치면 됩니다. 이미 채워진 칸은 자동 갱신이 덮어쓰지 않습니다.

## 예스24 Open API 이용 조건
도서 정보가 보이는 화면에 예스24 제공 정보임을 표시해야 하고(맨 아래 '도서 정보 제공: 예스24'), 상세 창에 예스24 상품 링크가 있어야 합니다. 둘 다 반영되어 있으니 지우지 마세요.
