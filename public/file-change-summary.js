export function formatChangedLineSummary(file) {
  const additions = file.additions ?? 0;
  const deletions = file.deletions ?? 0;
  if (!additions && !deletions) return null;

  const labels = [];
  const titles = [];
  if (additions) {
    labels.push(`+${additions}`);
    titles.push(`${additions} ${pluralize("line", additions)} added`);
  }
  if (deletions) {
    labels.push(`−${deletions}`);
    titles.push(`${deletions} ${pluralize("line", deletions)} removed`);
  }
  return {
    label: labels.join(" "),
    title: titles.join(", "),
  };
}

function pluralize(word, count) {
  return count === 1 ? word : `${word}s`;
}
