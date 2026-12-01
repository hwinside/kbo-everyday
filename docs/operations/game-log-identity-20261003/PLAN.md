# 2026-10-03 경기 로그 ID 복구 실행안 (리뷰용 초안, 미승인·미실행)

## 읽기 전용 조사
- 9/1 이후 운영 `player_game_log_ingestions` incomplete 23건을 조회했다.
- Naver `/schedule/games/{gameId}2026/record` 원본 23건을 재수집했다.
- 현행 이름+팀 resolver로 22경기에서 동명이인 34행을 재현했다:
  삼성 김태훈 투수 62360 (10행), 야수 65040 (5행), 이승현 60146/51454 (9행),
  한화 박준영 52731/56709 (6행), SSG 김민준 56840 (4행).
- 나머지 20260913LTKT0는 현행 코드에서도 unresolved=0이다. 과거 실패 선수·당시 원인은
  현재 ledger만으로 확정할 수 없다. 이미 해소된 매핑/원본 변경 가능성이 있으며 재적재 누락으로 분류한다.
- source playerCode/pcode를 canonical roster ID·팀·이름과 대조한 수정 빌드에서
  23/23 모두 unresolved=0, missingFields=0, raw=resolved=rows (합계 846행).
- 이는 순수 빌드 결과이며 운영 persisted hash 대조/복구 완료 증거가 아니다.
- 원본·조회 증거: workspace-samsoon/state/game-log-identity-20261003/.
  경기별 비교는 read-only-replay.json, 확정 범위는 game-ids.json.

## 코드·검증
- strict ledger/legacy builder 모두 같은 ID 검증 경로 사용. 알 수 없거나 모순된 ID에서
  이름 fallback 금지. ID 없는 기존 공급자는 기존 유일 이름 매칭만 유지(동명이인은 null).
- 투수가 타석에 나갈 수 있으므로 roster position으로 타격 행을 금지하지 않는다.
- 기존 외국인 numeric→canonical alias 유지. 전역 resolver·로스터 JSON 변경 없음.
- ID/이름/팀 불일치, 동일 팀 동일 역할 동명이인, 입력 순서, ID 없는 모호성 및 두 builder
  회귀를 기존 qa:game-log-ledger-orchestrator에 결속했다. 실행·판정은 삼식 담당.

## 재적재 실행 순서 (별도 운영 쓰기 승인 필요)
1. exact SHA 삼식 GO → 하린아빠 머지 승인 → Production 배포 확인.
2. 승인된 game-ids.json 23개 목록·SHA를 고정. 운영 23경기의 기존 로그 및 ledger를
   읽기 전용으로 별도 보관하고, 각 파일 SHA256 기록. 대상이 drift하면 재검토.
3. 동일 SHA에서 아래 dry-run (공식 일정으로 각 ID가 유일한 final인지 확인).
   `npx tsx scripts/backfill-game-log-ledger.mts --season 2026 --game-ids-file docs/operations/game-log-identity-20261003/game-ids.json`
4. 삼식 dry-run 검수 후 23경기 한정 실행 승인을 받는다. 승인 전 --apply 금지.
5. 같은 명령에 --apply 추가. 동시성 1, 첫 incomplete/throw에서 중단.
   성공 경기별 기존 atomic reconciliation·persisted hash 검증·ledger 완료 기록 사용.
   실패 시 선행 성공분은 유지되며 자동 재실행하지 않는다. 결과 불명확 시 DB부터 대조한다.
6. 삼식은 23개 ledger complete, expected/persisted count·hash, 선수 ID별 행 및
   사용자 기록/직관 통계 영향을 독립 QA한다. 코드 rollback만으로 데이터가 돌아가지 않는다.
   잘못된 귀속 발견 시 보관본 대조 후 별도 승인된 정정으로 복구한다.

## 재발 감지와 잔여 과제
- incomplete가 있으면 cron HTTP 500/job error로 표시한다. no-webhook이어도 success로
  가려지지 않으며 /admin/jobs에서 확인 가능하다. 외부 알림이 실제 발송된다는 뜻은 아니다.
- 알림 문구의 '미등록 추정'을 'ID·로스터 식별 미해결'로 정정한다.
- 과거 incomplete 자동 재시도는 이번에 켜지 않는다: 무기한 실패 순환/부하·원본 정정 범위
  통제가 필요하다. 후속안: oldest-first가 아닌 last_attempt 기준 순환, 1회 2경기 한도,
  일별 횟수 제한·재시도 간격·실패 격리·총 실행 예산 적용.
- 대안은 매일 이전 2일 창 밖 incomplete 조회와 알림이다. 현재 webhook 미설정이므로
  먼저 승인된 수신 경로를 구성해야 한다. 새 채널/비밀값 설정은 이 PR 범위에 넣지 않는다.

## 2026-12-01 추가 인계: 6/7 직관 통계 비교 복구 (미실행)

- 하린아빠 요청: #1660의 지연 개선만 안내하지 말고 팀 타율·ERA·홈런 비교도 복구한 뒤 회신
  (Slack C0AKRDUGC2U / 1796085820.249059). #1660의 머지 승인을 이 PR에 이월하지 않는다.
- 기존 #1524를 최신 main `69dbf3eb16255ff45a054242d604966660d064be`와 결합했다.
  기존 23경기 재적재는 이번 1경기 복구와 별도 범위이며 자동 포함하지 않는다.
- 대상 고정: `june7-game-ids.json`의 `20260607HHLT0` 한 경기.
- 12/1 읽기 전용 조회: 기존 38행, ledger incomplete/row_count_mismatch.
  Naver 원본은 39행이며 source ID가 있는 두 박준영 투수 행을 확인했다.
  `52731`: ⅔이닝(2아웃), 2자책, 0탈삼진, 2볼넷.
  `56709`: 2이닝(6아웃), 1자책, 1탈삼진, 2볼넷.
  공식 KBO 박스스코어의 이닝·자책과 일치한다. KBO 4사구=볼넷이라고 해석하지 않는다.
- 순수 strict replay 결과 raw=resolved=rows=39, unresolved/missing=0.
  기대 canonical hash `dada0e2171d1e7bc4adac9ee692c669533f3bda6010f34808628167cb87e2ca1`.
  양팀 투구 아웃은 각 30. ID별 변경 상세는 `june7-repair-diff.json`.
- 데이터 차이: 52731 투수 1행 추가, 기존 투수 6행 수정, 삭제 0행.
  분수 이닝 수정: 50556 3→5, 56536 0→1, 69213 6→7, 55743 0→1, 65616 0→2.
  56709는 outs 0→6, er 2→1, k 0→1. 타자 25행은 변경 없음.
  39행 전체를 기존 atomic reconcile RPC로 재적재한 뒤 재조회 count/hash 검증으로만
  ledger complete를 기록한다. ledger 플래그만 바꾸거나 부분 데이터의 표시 제한을 풀지 않는다.
- 원본 회귀 fixture: `scripts/qa/fixtures/game-log-20260607HHLT0.json`.
  기존 CI orchestrator에 이미 연결된 ID QA에 39행/두 ID별 수치/순서 역전/양팀 30아웃 단언 추가.
- 현재: 운영 DB 쓰기 없음. 순수 replay는 운영 persisted 검증이나 사용자 화면 QA가 아니다.

### 1경기 실행 게이트
1. 새 exact SHA 삼식 GO → 하린아빠 해당 SHA 머지 승인 → Production READY 확인.
2. 쓰기 전 대상 1경기 rows+ledger 보관/해시 및 현재 source를 다시 대조한다.
   원본·대상·기대 hash가 다르면 중단하고 실행안을 갱신한다.
3. 아래 dry-run과 삼식 검수 후, **이 1경기/위 변경값의 운영 DB 재적재 명시 승인**을 받는다.
   `npx tsx scripts/backfill-game-log-ledger.mts --season 2026 --game-ids-file docs/operations/game-log-identity-20261003/june7-game-ids.json`
   CLI Naver 원본 조회는 이번 조사 중 timeout, Aside 브라우저 GET은 성공했다.
   실행 시 조회 실패하면 --apply하지 않는다. 테스트용 fetchBoxscore 주입으로 운영 검증을 우회하지 않는다.
4. 승인된 동일 명령에 --apply. 첫 실패 시 중단; 결과 불명확하면 재실행 대신 DB 조회.
5. 삼식 독립 QA: 39행/count/hash/두 박준영 귀속/각 팀 30아웃, 제보자 동일 경기 전용계정의
   팀 타율·ERA·홈런 상태와 실제 화면, 2025 전환·반복 속도 회귀 확인.
   네이티브 실기기와 제보 당시 증상 동일성은 별도 미검증으로 남긴다.
6. 전체 비교 복구 PASS 후 삼식이 사용자 회신. 기존 pending 자동초안은 그대로 보내지 않는다.

### 영향·복구
- 2026-12-01 09:52 삼식 독립 운영 조회(Slack 1796086351.051519): 2026 원장 전체
  incomplete 75건(unresolved_player 48, row_count_mismatch 26, boxscore_unavailable 1),
  complete 646건. 제보자 2026 직관 11경기 중 incomplete는 20260607HHLT0 한 건.
  이 수치는 원장 전체 조회이며 공식 정규 720경기 ID와의 집합 대조 결과는 아니다.
  이번 1경기 적용만으로 나머지 74건이나 다른 사용자의 비교 숨김이 모두 해결되지는 않는다.
  기존 23경기와 나머지는 별도 원본·diff 검수 및 쓰기 범위 승인이 필요하다.
- 해당 경기 선수 기록을 읽는 선수 페이지·직관 통계 등에도 정확한 수치가 반영된다.
  사용자 직관 기록/사진/영상/개인정보는 쓰지 않는다.
- 잘못된 보정 시 코드 revert만으로 DB는 돌아가지 않는다. 사전 rows+ledger와 ID별 hash를
  대조해 원상복구 변경안을 만들고 별도 승인 후 복원한다. 임의 삭제/반복 적용 금지.

## 2026-12-01 reviewed KBO input follow-up

- New PR based on main f69ea9382 after #1524 merge. Implementation owner 삼순; independent reviewer 삼식. Review round 0 for this new input-path PR (#1524 history R3 preserved).
- Data review PASS: Slack 1796090855.403309, thread 1795323733.278939. Exactly 20260607HHLT0, raw KBO reconstruction -> strict 39 rows, canonical dada0e2171d1e7bc4adac9ee692c669533f3bda6010f34808628167cb87e2ca1.
- File mode requires single --game-ids-file; fixed game identity and hash preflight before crawler imports/DB client. Existing atomic reconcile/persisted hash validation retained. Apply requires exclusive, readback-verified target rows + ledger backup, baseline 38+1.
- Regression added to existing ledger CI chain; independent execution/QA belongs to 삼식. Local TypeScript and changed-file eslint pass. No operating DB write, no apply, no merge approval obtained.
- Next: exact-SHA review GO -> owner merge approval -> merge -> official-source dry-run review -> separate scoped DB approval -> backup/diff recheck/apply -> 삼식 API and End-User QA. No expansion to remaining 74 games; no CS reply yet.

- #1662 R1 NO-GO exact 17ae780d9, Slack1796091195.227629: query-guard rejected two backup reads. Rework 1: cap logs at 100 and ledger at 2 (above baseline), add under/over/limit-truncation baseline rejection regression, relocate accidental root PLAN here. Other four wiring mutations remain P1, not claimed covered. No DB writes.
