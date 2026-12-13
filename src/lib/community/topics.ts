export type Topic = "baseball" | "daily";
export type Filter = Topic | "all";
export function blockState(user: string | undefined, loadedFor: string | undefined, ids: ReadonlySet<string>, author: string) {
  if (!user) return "visible";
  if (user !== loadedFor) return "waiting";
  return ids.has(author) ? "hidden" : "visible";
}
const marker = /^(?:#자유이야기(?:\s+|$))+/u;

// Visible, editable label compatible with existing search, post detail and older clients.
export function topicText(text: string, topic: Topic) {
  const body = text.trim().replace(marker, "");
  return topic === "daily" ? `#자유이야기 ${body}`.trim() : body;
}
export function inTopic(text: string | null, filter: Filter) {
  return filter === "all" || marker.test(text?.trimStart() ?? "") === (filter === "daily");
}
export function preference(value: string | null): Filter {
  return value === "daily" || value === "baseball" ? value : "all";
}
