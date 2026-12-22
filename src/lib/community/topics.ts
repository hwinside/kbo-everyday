export function blockState(user: string | undefined, loadedFor: string | undefined, ids: ReadonlySet<string>, author: string) {
  if (!user) return "visible";
  if (user !== loadedFor) return "waiting";
  return ids.has(author) ? "hidden" : "visible";
}

// PostgREST may throw a plain object. Never expose raw DB errors or constraint details.
export function commentFailure(error: unknown, fallback = "댓글 저장에 실패했어요"): string {
  if (error && typeof error === "object" && "code" in error && "message" in error &&
      (error.code === "PT422" || error.code === "PT429") && typeof error.message === "string") {
    return error.message.trim() || fallback;
  }
  return fallback;
}
