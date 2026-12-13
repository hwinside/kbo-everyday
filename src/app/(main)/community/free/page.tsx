"use client";

import { useState, useCallback } from "react";
import { Pencil } from "lucide-react";
import { useAuth } from "@/lib/supabase/AuthContext";
import { toggleLike } from "@/lib/supabase/usePosts";
import CommunityWriteFlow from "@/components/community/CommunityWriteFlow";
import PhotoFeed from "@/components/community/PhotoFeed";
import { useUnifiedFeed } from "@/lib/supabase/useUnifiedFeed";
import { useFeedScrollRestore } from "@/lib/community/useFeedScrollRestore";

export default function FreeBoardPage() {
  const { user } = useAuth();
  const [showLogin, setShowLogin] = useState(false);
  const [showEntry, setShowEntry] = useState(false);
  const feedPath = "/community/free";
  const { posts, likedIds, loading, loadingMore, hasMore, loadMore, setPostLiked, reload,
    feedKey, pageCountRef, pendingScrollY, consumePendingScroll, fetchError, loadMoreError, retryLoadMore,
  } = useUnifiedFeed({ kind: "daily" }, 20, { restorePath: feedPath });
  useFeedScrollRestore({ feedKey, feedPath, pageCountRef, loading, pendingScrollY, consumePendingScroll });
  // 좋아요: optimistic 토글 → 서버 반영 → 실패/불일치 시 롤백·reconcile. 비로그인은 no-op.
  const handleLike = useCallback(
    async (postId: number) => {
      if (!user) return;
      const wasLiked = likedIds.has(postId);
      const next = !wasLiked;
      setPostLiked(postId, next);
      try {
        const serverLiked = await toggleLike(postId);
        if (serverLiked !== next) setPostLiked(postId, serverLiked);
      } catch {
        setPostLiked(postId, wasLiked);
      }
    },
    [user, likedIds, setPostLiked],
  );

  function handleWrite() {
    if (!user) {
      setShowLogin(true);
      return;
    }
    setShowEntry(true);
  }

  return (
    <div className="mx-auto max-w-lg pb-24">
      <p className="px-5 py-4 text-sm text-text-secondary">비야구 게시판 · 팀 태그 없이 일상과 인사를 나눠요.</p>
      {fetchError ? <button className="min-h-11 w-full" onClick={() => void reload()}>글을 불러오지 못했어요. 다시 시도</button>
        : <PhotoFeed posts={posts} loading={loading} onLike={handleLike} likedIds={likedIds} />}
      {hasMore && !loading && !fetchError && (
        <button type="button" className="min-h-11 w-full text-sm text-accent" disabled={loadingMore}
          onClick={() => void (loadMoreError ? retryLoadMore() : loadMore())}>
          {loadingMore ? "불러오는 중…" : loadMoreError ? "다시 시도" : "이전 글 더 보기"}
        </button>
      )}

      {/* FAB */}
      <button
        onClick={handleWrite}
        className="fixed bottom-24 right-5 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-accent text-white shadow-lg shadow-accent/30 transition-transform hover:scale-105 active:scale-95"
      >
        <Pencil size={24} />
      </button>

      <CommunityWriteFlow
        mode={showLogin ? "login" : showEntry ? "entry" : null}
        onClose={() => { setShowEntry(false); setShowLogin(false); }}
        onPosted={reload}
        initialDaily
      />
    </div>
  );
}
