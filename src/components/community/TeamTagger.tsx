"use client";

import { useEffect, useMemo, useRef } from "react";
import { ALL_TEAMS_WARNING, isAllTeamsSelected } from "@/lib/utils/post-scope";
import { TEAMS, getTeamBgColor, getTeamById } from "@/lib/constants/teams";
import { useAuth } from "@/lib/supabase/AuthContext";

interface TeamTaggerProps {
  pollOptions?: boolean;
  /** 선택된 팀 슬러그 배열 (복수). team_tags 와 동일 포맷. */
  selectedSlugs: string[];
  onToggle: (slug: string) => void;
}

/**
 * 팀 태그 다중 선택 칩.
 * - 모든 구단을 토글 칩으로 노출, 복수 선택 가능.
 * - 최애팀(profile.team_id)이 있으면 맨 앞으로 정렬. 기본 선택은 부모가 selectedSlugs로 주입.
 * - 글은 최소 1팀을 태그해야 한다(하린아빠 2026-08-06).
 * - "전체 선택" 단축 칩은 제거됨(하린아빠 2026-08-16) — 전체공개하려면 10구단을 하나씩 다 골라야 한다.
 */
export default function TeamTagger({ selectedSlugs, onToggle, pollOptions = false }: TeamTaggerProps) {
  const { profile } = useAuth();
  const showWarning = !pollOptions && isAllTeamsSelected(selectedSlugs);
  const warningRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (showWarning) warningRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [showWarning]);
  const favoriteTeamId = (profile as Record<string, unknown> | null)?.team_id as number | undefined;

  // 최애팀을 맨 앞으로 (없으면 기본 순서).
  const orderedTeams = useMemo(() => {
    const fav = favoriteTeamId ? getTeamById(favoriteTeamId) : undefined;
    if (!fav) return TEAMS;
    return [fav, ...TEAMS.filter((t) => t.id !== fav.id)];
  }, [favoriteTeamId]);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-text-primary">{pollOptions ? "투표 항목" : "팀 태그 필수"}</p>
        <span aria-live="polite" className="text-xs font-medium text-text-secondary">
          {selectedSlugs.length ? `${selectedSlugs.length}개 선택` : pollOptions ? "팀 선택" : "1개 이상 선택"}
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {orderedTeams.map((team) => {
          const selected = selectedSlugs.includes(team.slug);
          return (
            <button
              key={team.slug}
              type="button"
              onClick={() => onToggle(team.slug)}
              className={`min-h-9 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                selected ? "" : "bg-bg-tertiary text-text-secondary"
              }`}
              style={
                selected
                  ? { backgroundColor: getTeamBgColor(team), color: "#fff" }
                  : undefined
              }
              aria-pressed={selected}
              data-selected={selected}
            >
              {team.shortName}
            </button>
          );
        })}
      </div>
      {showWarning && (
        <p ref={warningRef} role="alert" data-all-teams-warning
          className="scroll-mb-24 rounded-xl border-l-4 border-accent bg-accent/10 p-3 text-sm font-semibold leading-relaxed text-text-primary break-keep">
          {ALL_TEAMS_WARNING}
        </p>
      )}
    </div>
  );
}
