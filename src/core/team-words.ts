// The word Didi reads for the group of bots (D-619).

/** The team as a group is called the Council in the records. Didi reads "the team" (D-619). */
export function inTeamWords(text: string): string {
  return text
    .replace(/\bThe Council\b/g, "The team")
    .replace(/\bthe Council\b/g, "the team")
    .replace(/\bCouncil\b/g, "team");
}
