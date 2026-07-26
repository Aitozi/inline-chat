export function locateCommentInDiff(diffFiles, comment) {
  const file = diffFiles.find((item) => item.path === comment.filePath);
  if (!file) return null;
  const lines = file.hunks.flatMap((hunk) => hunk.lines).filter((line) => line.newLine !== null);
  if (comment.kind === "file-summary") {
    const anchor = lines.find((line) => line.newLine === comment.startLine);
    return anchor ? { lineNumber: anchor.newLine } : null;
  }
  const exact = lines.find((line) =>
    line.newLine === comment.startLine
    && (!comment.selectedText || line.content === comment.selectedText)
  );
  if (exact) return { lineNumber: exact.newLine };
  if (!comment.selectedText) return null;
  const sameLineContainingSelection = lines.find((line) =>
    line.newLine === comment.startLine
    && line.content.includes(comment.selectedText)
  );
  if (sameLineContainingSelection) return { lineNumber: sameLineContainingSelection.newLine };
  const fuzzy = lines.find((line) => line.content === comment.selectedText);
  return fuzzy ? { lineNumber: fuzzy.newLine } : null;
}

export function isCommentOutdated(comment, location) {
  if (!location) return true;
  return comment.kind !== "file-summary" && Boolean(comment.targetChanged);
}
