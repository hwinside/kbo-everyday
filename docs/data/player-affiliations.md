# 공식 발표 기반 선수 소속 반영

구현 참조 초안. 운영 위키 게시/배포 완료 문서가 아니다.

`players-roster.json`은 현재 소속 SSOT다. 시즌 기록은 해당 시즌 소속이므로
스토브리그 소속의 근거로 사용하지 않는다. 선수 ID·과거 경기/시즌 기록은 변경하지 않는다.

1. 구단/KBO 공식 발표를 확인한다. 루머·FA 신청·협상 보도는 반영하지 않는다.
2. `src/lib/constants/player-affiliations.json`에 canonical `kboId`, 이름,
   이전/신규 `teamId`, 발표일(`announcedAt`), 현재 소속 표시 적용일(`effectiveDate`),
   공식 발표 `sourceUrl`, 새 등번호(`backNo`)를 추가한다.
   발표 시점부터 새 소속으로 표시하되 별도 발효일이 명시된 경우 그 날짜를 사용한다.
   새 등번호가 확인되지 않으면 `-`(미정). 이전 팀 등번호를 추정해 이월하지 않는다.
3. `node scripts/apply-player-affiliations.mjs`로 dry-run을 확인한 뒤 `--write`로 반영한다.
4. `node scripts/validate-roster.mjs`, `node --test tests/player-affiliations.test.mjs`,
   기존 identity/derived 검증을 통과시킨 뒤 PR→exact SHA 리뷰→머지 승인→배포→독립 QA.
   새벽 크롤을 기다릴 필요는 없지만 운영 배포 전 리뷰·승인 절차는 동일하다.

새벽 크롤의 최종 roster 저장 전에 동일 원장을 적용하므로 이전 시즌 팀으로 되돌아가지 않는다.
기존 roster validator도 원장과의 차이를 차단한다. 원장 추가는 자동 뉴스 판정이 아니라
공식 근거를 확인한 운영 변경이다. 미래 적용일은 KST 날짜에 도달한 후 다음 갱신/배포에 반영된다.
재이적은 기존 행 삭제 대신 연속된 이벤트를 추가한다. 같은 날 충돌·미등록 ID·이름 불일치·
연결되지 않는 이적은 차단한다. 이후 공식 등번호 확정 시 최신 이벤트의 `backNo`와 근거를 갱신한다.
방출·은퇴·신규 선수 등록은 이 구단 간 이적 경로의 대상이 아니며 기존 등록/상태 관리 경로를 따른다.

롤백은 원장과 roster 변경을 함께 되돌리는 PR로 처리한다. 원장만 남긴 채 roster를 되돌리면
validator가 의도적으로 차단한다. `.github/workflows` 및 DB는 변경하지 않는다.
