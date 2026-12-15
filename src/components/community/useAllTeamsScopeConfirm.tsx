"use client";

import { useCallback, useId, useRef, useState } from "react";
import { ALL_TEAMS_WARNING } from "@/lib/utils/post-scope";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";

/**
 * "전체구단 공개" 확인 모달 (하린아빠 스펙 2026-08-16).
 *
 * 유저가 10개 구단을 하나씩 다 골라(= 전체공개 시도) 등록을 누르면, 작성 화면 3종
 * (일반·사진·투표)이 이 훅으로 확인창을 띄운다.
 *   · 예   → 전체구단 공개로 그대로 등록
 *   · 아니요 → 등록하지 않고 초안 유지 + 공개범위를 최애팀 1개로 축소
 * 판정은 규칙 기반(10팀 전부 선택)이며 내용 AI 판정이 아니다.
 *
 * z-index: 투표 컴포저(z-[10000])·팀 선택 시트(z-[10002]) 위로 확실히 뜨도록
 * **document.body 로 portal** + z-[10050]. 컴포저 안에 그대로 렌더하면
 * 상위 stacking context 에 갇혀 뒤로 가려진다(삼순 NO-GO 2026-08-16).
 *
 * promise 기반으로 3종 컴포저가 문구·동작을 공유한다:
 *   const { confirmAllTeamsScope, allTeamsScopeDialog } = useAllTeamsScopeConfirm();
 *   ... if (await confirmAllTeamsScope()) { 등록 } else { 최애팀 축소 }
 *   ... return (<> ...컴포저... {allTeamsScopeDialog} </>)
 */
export function useAllTeamsScopeConfirm() {
  const titleId = useId();
  const warningId = useId();
  const [open, setOpen] = useState(false);
  const resolverRef = useRef<((v: boolean) => void) | null>(null);

  const confirmAllTeamsScope = useCallback(() => {
    setOpen(true);
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
    });
  }, []);

  const settle = useCallback((value: boolean) => {
    setOpen(false);
    const resolve = resolverRef.current;
    resolverRef.current = null;
    resolve?.(value);
  }, []);

  const content = (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[10050] bg-black/70"
            onClick={() => settle(false)}
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.94 }}
            transition={{ type: "spring", damping: 26, stiffness: 320 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={warningId}
            data-all-teams-scope-confirm
            className="fixed left-1/2 top-1/2 z-[10050] max-h-[90dvh] overflow-y-auto w-[min(20rem,calc(100vw-2.5rem))] -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-bg-secondary p-5 shadow-xl"
          >
            <h2 id={titleId} className="text-base font-bold text-text-primary">전체 팀에 등록할까요?</h2>
            <p id={warningId} className="mt-3 rounded-xl border-l-4 border-accent bg-accent/10 p-3 text-sm font-semibold leading-relaxed text-text-primary break-keep">
              {ALL_TEAMS_WARNING}
            </p>
            <p className="mt-3 text-xs leading-relaxed text-text-secondary">
              ‘태그 다시 선택’을 누르면 글은 그대로예요. 최애팀이 있으면 해당 팀만 남고, 없으면 선택한 팀이 유지돼요.
            </p>
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => settle(false)}
                data-scope-confirm-no
                className="flex-1 rounded-xl bg-bg-tertiary py-3 text-sm font-semibold text-text-secondary"
              >
                태그 다시 선택
              </button>
              <button
                type="button"
                onClick={() => settle(true)}
                data-scope-confirm-yes
                className="flex-1 rounded-xl bg-accent py-3 text-sm font-semibold text-white"
              >
                전체 팀에 등록
              </button>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );

  // SSR에서는 닫힌 상태이며, 브라우저에서만 body에 띄운다.
  const allTeamsScopeDialog = typeof document === "undefined" ? null : createPortal(content, document.body);

  return { confirmAllTeamsScope, allTeamsScopeDialog };
}
