export function codexThreadUrl(threadId) {
  const normalized = typeof threadId === "string" ? threadId.trim() : "";
  return normalized ? `codex://threads/${encodeURIComponent(normalized)}` : null;
}
