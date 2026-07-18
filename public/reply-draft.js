export function normalizeReplyDraft(draft) {
  if (!draft || typeof draft.commentId !== "string" || typeof draft.body !== "string") return null;
  const length = draft.body.length;
  const selectionStart = clampSelection(draft.selectionStart, length);
  const selectionEnd = Math.max(selectionStart, clampSelection(draft.selectionEnd, length));
  return { commentId: draft.commentId, body: draft.body, selectionStart, selectionEnd };
}

function clampSelection(value, length) {
  return Math.min(length, Math.max(0, Number.isInteger(value) ? value : length));
}
