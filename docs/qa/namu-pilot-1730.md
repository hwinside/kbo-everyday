# 나무위키 두 선수 교체·복구 절차

이 PR 자체는 **실행 승인이 아니다**. 승인받은 배포·migration 상태를 먼저 확인한다. 정기 수집 및 구자욱은 별도 보류. 실행기는 나무위키를 요청하지 않는다. Node 24 및 저장소 의존성이 필요하다.

## 한 선수씩 미리보기

```sh
pilot() { node --import tsx scripts/baseball-qa/rag/run-namu-pilot.mjs "$@"; }
pilot --player 64340 --snapshot "$SNAPSHOT" --capture "$A17_DIR/phone1.json"
pilot --player 68242 --snapshot "$SNAPSHOT" --capture "$A17_DIR/phone2.json"
```

비공개 기존 원장+활성 행 전체와 A17 본문을 함께 지문으로 고정한다. 파일 내용·순서가 다르면 중단한다. 모델과 기존 벡터가 검토된 두 자료만 허용한다. `replaced`/`inserted`는 교체 행 수, `changed`는 위치별 내용 지문이 다른 신규 행 수, `embeddings`는 서로 다른 신규 모델 입력 수다. 비용은 [표준 텍스트 가격](https://ai.google.dev/gemini-api/docs/pricing) $0.20/100만 토큰 × UTF-8 바이트 수(1바이트당 1토큰 가정)로 보수적으로 추정한다. 실제 청구액이 아니다.

## 승인 후에만 실행

위 한 명의 명령에 `--apply --confirm "$PREVIEW_CONFIRM" --receipt "$PRIVATE_ABSOLUTE_PATH"`를 추가한다. `NEXT_PUBLIC_SUPABASE_URL`이 승인된 대상인지 확인하고 `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`는 보호된 환경에서만 제공한다. 제출 전 활성 세대·지문과 7일 기한을 확인한다. 신규 입력은 실제 `embedDocument` 전용이다. 실행 전 전용 디렉터리에 새 0600 JSONL 파일을 만들며 덮어쓰지 않는다. 응답을 받으면 마지막 줄에 백업 UUID를 보존한다. 오류·시간 초과·영수증 불완전 시 자동 재실행하지 말고 원장과 백업의 세대·지문·기록 시각을 대조한다. 한 명의 색인·검색·답변 검증 전 다음 선수로 진행하지 않는다.

## 복구

```sh
pilot --restore "$PRIVATE_ABSOLUTE_PATH"
# 복구 대상 확인·승인 후 위 출력의 별도 confirm 사용
pilot --restore "$PRIVATE_ABSOLUTE_PATH" --apply --confirm "$RESTORE_CONFIRM"
```

동일 DB만 허용한다. 후속 갱신·손상·재복구 거부 시 강제 덮어쓰기 금지. 복구 후 원본과 활성 전체 행 및 벡터를 대조한다. 비공개 자료·영수증은 저장소 밖에 보관한다.

## 독립 검증

`npm run qa:namu-refresh`는 CI에서 Chrome과 PGlite를 사용한다. 로컬은 Playwright Chromium이 필요하다. 별도 비공개 재생은 `TMPDIR=<짧은 절대경로> python3 tests/namu-pg.py "$SNAPSHOT" "$A17_DIR"`로 격리 PG17+pgvector에서 실행한다. 이 비공개 시험만 신규 임베딩을 모의하며 실행기와 RPC 입력 생성 모듈을 공유한다.
