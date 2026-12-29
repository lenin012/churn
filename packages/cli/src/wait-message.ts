// What a project that waits for a release says (ADR 0106). On its own, so that `db.ts` imports none of the code that
// reads a commit for `pending-runtime-update.ts`, which imports `db.ts`.

export const UPDATE_STEP = "churn update";

export function waitMessage({ commit, reason }: { commit: string; reason: string }): string {
  return `the selected Churn release cannot read commit ${commit.slice(0, 7)}: ${reason.replace(/\s*\n\s*/g, " ")}; \
run \`${UPDATE_STEP}\``;
}
