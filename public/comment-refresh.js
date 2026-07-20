export function shouldDeferCommentRefresh({ isEditing, force = false } = {}) {
  return Boolean(isEditing && !force);
}
