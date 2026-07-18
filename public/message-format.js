export function normalizeStructuredMessageText(text) {
  return String(text ?? "")
    .replaceAll("\\r\\n", "\n")
    .replaceAll("\\n", "\n");
}
