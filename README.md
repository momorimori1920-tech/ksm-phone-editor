# 폰 채보 에디터

안드로이드 크롬 홈 화면 앱(PWA)용 KSM 채보 에디터. 빌드 과정 없는 정적 파일이다.

- `index.html`, `src/` : 앱 본체 (바닐라 JS 모듈)
- `src/kson.js` : kson 읽기/쓰기. 저장 때 `note.bt`, `note.fx`만 바꿔 쓰고 나머지 글자는 그대로 둔다.
- `src/timing.js` : 마디(박자 변경 반영), 시간→펄스, 격자 맞춤
- `src/store.js`, `src/zip.js`, `api/` : 서버 보관함 (Vercel Blob, 공개 저장소). 경로 `songs/<시각~곡명>/<0|v시각>/<파일>`. `0`은 PC에서 올린 원본, `v…`는 에디터 저장본(최신만 남김)
- `sw.js`, `manifest.webmanifest`, `icon-*.png` : 홈 화면 앱·오프라인
- 노브(LASER, K-Shoot Editor 방식): 톡 = 점, 같은 높이에 점 두 개 = 직각, 길게 눌러 끌기 = LASER 그리기, 점 잡고 끌기 = 이동. 구간 끝, 레인 이탈(×2, 폰에서는 같은 폭으로 그리고 ×2 표시), 위치 격자 5/9/51칸. 수정한 구간만 다시 쓰고 나머지 글자는 그대로.
- 스킨: `skin/` = KSM 폴더 imgs/editor 그림(노트 · 롱 FX · LASER 표시 · 도구 아이콘), 9-slice로 그림
- BPM / 박자(메뉴): 톡 = BPM 변경, 길게 = 박자 변경. 재생(메뉴): 현재 위치부터 음원과 함께 스크롤
- 기능 진행표: `docs/kse-features.md` (무엇이 되고 안 되는지는 여기)
- `src/game.js`, `skin/game/` : 테스트 플레이(KSM imgs). `skin/se/` : 직각음 · ASSIST TICK (KSM se)
- `test/laser-roundtrip.mjs` : songs 폴더 전체 kson으로 노브 왕복 시험 (`node test/laser-roundtrip.mjs 폴더`)
- `test/roundtrip.mjs` : 실제 kson 파일로 왕복 시험 (`node test/roundtrip.mjs 파일들...`)
- `docs/kse-korean-strings.json` : K-Shoot Editor v2.2.1 한국어 번역 문구 전체 (화면 문구는 여기를 따른다)

로컬 확인: `python3 -m http.server 4400` 후 브라우저에서 http://localhost:4400
