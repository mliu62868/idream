/**
 * SPEC: igrep.mem/3 resident memory reaches a normal Turn as its `# Forget`
 * block only: tombstones that zero-model maintain derives from the user's own
 * committed requests to forget something.
 *
 * INTENT: 0.1.172 removed the profile lane that used to supply resident user
 * facts (and the host-side verifier that guarded them). Its note files
 * (USER.md, NOTES.md, notes/PENDING.md) are written only through
 * memory_record or Dream; this host exposes neither, so wake budgets them to
 * zero (observeIgrepWake) and nothing else can become resident.
 *
 * INVARIANT: the tombstones quote historical user words. They stay in the
 * per-turn context boundary, never the system prompt, and the host writes its
 * own framing instead of passing on igrep's heading.
 */
export function renderResidentMemory(resident: string): string {
  const lines = resident.split("\n")
    .map(line => line.trim())
    .filter(line => line && !line.startsWith("#"));
  if (lines.length === 0) return "";
  return [
    "In earlier conversations the person asked you to forget the following. Do not use, mention or allude to it:",
    "",
    ...lines,
  ].join("\n");
}
