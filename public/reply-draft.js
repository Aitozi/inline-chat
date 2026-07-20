export function normalizeReplyDraft(draft) {
  if (!draft || typeof draft.commentId !== "string" || typeof draft.body !== "string") return null;
  const length = draft.body.length;
  const selectionStart = clampSelection(draft.selectionStart, length);
  const selectionEnd = Math.max(selectionStart, clampSelection(draft.selectionEnd, length));
  return { commentId: draft.commentId, body: draft.body, selectionStart, selectionEnd };
}

export function saveReplyDraft(drafts, draft) {
  const normalized = normalizeReplyDraft(draft);
  if (normalized) drafts.set(normalized.commentId, normalized);
  return normalized;
}

export function getReplyDraft(drafts, commentId) {
  return normalizeReplyDraft(drafts.get(commentId));
}

function clampSelection(value, length) {
  return Math.min(length, Math.max(0, Number.isInteger(value) ? value : length));
}
