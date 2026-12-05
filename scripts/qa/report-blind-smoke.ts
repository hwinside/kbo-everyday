// QA 스모크 — 신고 자동 블라인드 안내(순수 함수) 검증.
// report-blind 모듈은 send-ops-message 를 type-only 로만 참조하므로 supabase 싱글톤을
// 로드하지 않는다. 그래도 방어적으로 더미 env 를 선주입한다(프로덕션 무변경).
process.env.NEXT_PUBLIC_SUPABASE_URL ||= "http://localhost:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= "smoke-test-anon-key";

import {
  REPORT_BLIND_THRESHOLD,
  blindTargetLabel,
  buildBlindNotice,
} from "../../src/lib/moderation/report-blind";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean) {
  if (cond) {
    pass++;
  } else {
    fail++;
    console.error(`  ✗ ${name}`);
  }
}

// 임계값 — 하린아빠 지시 "3회 이상"
check("임계값은 3", REPORT_BLIND_THRESHOLD === 3);

// 대상 라벨
check("chat → 채팅 메시지", blindTargetLabel("chat") === "채팅 메시지");
check("post → 게시글", blindTargetLabel("post") === "게시글");
check("comment → 댓글", blindTargetLabel("comment") === "댓글");
check("unknown → 게시물 폴백", blindTargetLabel("weird") === "게시물");

// 안내 문안: 대상 라벨 치환 + 핵심 문구 포함
const chatNotice = buildBlindNotice(blindTargetLabel("chat"), 123);
check("문안에 운영팀 서두", chatNotice.includes("크보팬 운영팀"));
check("채팅 삭제 안내", chatNotice.includes("채팅 메시지가 삭제되었습니다"));
check("채팅 복구 불가 안내", chatNotice.includes("복구되지 않습니다"));
check("채팅 복구 약속 금지", !chatNotice.includes("다시 보이도록") && !chatNotice.includes("임시로"));
check("대상 번호", chatNotice.includes("채팅 메시지 #123"));
check("위반 미확정", chatNotice.includes("위반이 확정되는 것은 아닙니다"));
check("제재 예고 제거", !chatNotice.includes("반복될 경우"));
check("문안에 운영정책 근거", chatNotice.includes("운영정책"));
check("chat 문안에 '채팅 메시지' 라벨", chatNotice.includes("채팅 메시지"));

const postNotice = buildBlindNotice(blindTargetLabel("post"));
check("post 문안에 '게시글' 라벨", postNotice.includes("게시글"));
check("post 문안엔 '채팅 메시지' 미포함", !postNotice.includes("채팅 메시지"));

const commentNotice = buildBlindNotice(blindTargetLabel("comment"));
check("comment 문안에 '댓글' 라벨", commentNotice.includes("댓글"));

for (const notice of [chatNotice, postNotice, commentNotice]) {
  check("이의제기 답장 안내", notice.includes("이 쪽지에 답장해 주세요"));
}
for (const notice of [postNotice, commentNotice]) {
  check("글·댓글 임시 숨김 및 복구 안내", notice.includes("임시로 숨겨졌습니다") && notice.includes("다시 보이도록"));
}

// 문안 안정성: 빈 값/줄바꿈 구조
check("문안은 5줄 구조", chatNotice.split("\n").length === 5);
check("문안 비어있지 않음", chatNotice.trim().length > 0);

console.log(`\nreport-blind smoke: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
