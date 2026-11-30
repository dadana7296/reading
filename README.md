# 나의 책장

국립중앙도서관에서 책을 찾아 노션 '도서 DB'에 추가하고, 책장처럼 보여주는 웹앱이에요.

- `index.html` : 앱 화면 (깃허브 페이지로 공개)
- `worker/worker.js` : 중계 서버 (클라우드플레어 워커). 국립중앙도서관·노션 키는 여기에만 비밀값으로 보관
- 키는 이 저장소에 절대 넣지 않아요

## 처음 한 번만 하는 설정

### 1. 노션 연결
1. https://www.notion.so/profile/integrations 에서 새 통합 `독서앱` 만들기 → 키 복사
2. 노션에서 **「독서 기록 | 나만의 작은 도서관」** 페이지 열기 → 오른쪽 위 `···` → **연결(Connections)** → `독서앱` 추가

### 2. 중계 서버 (클라우드플레어)
1. https://dash.cloudflare.com → **Workers & Pages** → **만들기(Create)** → **Worker** → 이름 `reading` → 배포
2. **코드 편집(Edit code)** → 기존 코드를 지우고 `worker/worker.js` 내용을 붙여넣기 → **배포(Deploy)**
3. 워커의 **설정(Settings) → 변수 및 비밀(Variables and Secrets)** 에서 **비밀(Secret)** 으로 3개 추가
   - `NLK_KEY` : 국립중앙도서관 인증키
   - `NOTION_TOKEN` : 노션 연결 키
   - `APP_TOKEN` : 앱 비밀번호 (길게, 아무 문자열)
4. 워커 주소(`https://reading.○○○.workers.dev`) 복사

### 3. 앱 화면 공개 (깃허브 페이지)
저장소 **Settings → Pages → Branch: main / (root) → Save**
몇 분 뒤 `https://dadana7296.github.io/reading/` 에서 열려요.

### 4. 앱 설정
앱 오른쪽 위 ⚙ → 서버 주소와 앱 비밀번호 입력 → **연결 확인** → 저장
폰·갤탭 크롬 메뉴에서 **홈 화면에 추가** 하면 앱처럼 쓸 수 있어요.

## 서버 자동 배포
클라우드플레어 워커가 이 저장소(main)에 연결돼 있어서, `worker/worker.js`를 고쳐 올리면 자동으로 배포돼요 (`wrangler.toml` 사용).

## 노션에 저장되는 칸
이름, 저자, 옮긴이, 출판사, 전체페이지, ISBN, 판형, 상태, 시작일, 종료일, 평점, 표지, 책등, 책장 순서, 통계 DB(자동 연결)

## 일부러 안 만든 것
- 책 삭제 (노션에서 직접)
