# 0104: The owner may restore the model of earlier attempts

- Status: proposed
- Date: 2026-12-29
- Supersedes: nothing. It replaces one part of [0100](0100-record-factory-run-usage-and-landed-lines.md): "no backfill", for the model, the number of model calls and the cache lifetimes only. The rest of 0100 stays.
- Related: [0064](0064-record-attempt-usage-for-timing.md), [0082](0082-installations-run-owner-selected-releases.md), [0101](0101-report-local-list-price-equivalents.md)

## Context

Attempts that ended before [0100](0100-record-factory-run-usage-and-landed-lines.md) recorded tokens but no model, so a report cannot price them ([0101](0101-report-local-list-price-equivalents.md)). The owner asked for their price. Their transcripts and launch records may still say which model ran.

## Decision

**Only the owner's `churn restore-usage` restores**, for the project it is run in. A worker may not run it. No migration backfills.

**`attempts` gains two nullable columns:** `harness`, which each launch now records, and `model_source`, which is `restored` for a model read from a transcript and `inferred` for one taken from a declaration. With a model, NULL means it was recorded at settlement.

**Only what is missing is written.** A legacy attempt has ended, has tokens and has nothing recorded about its model. An attempt with a call count but no model used several models and is left alone. A harness is written only where there is none. Token totals are never written.

**A transcript is read for one launch only:** from where that launch began to where the next one in the same file began.

- The model is restored if the reading names one, and either both ends are known or the four token counts equal the recorded ones.
- The call count and the cache lifetimes are restored only if the counts are equal.
- A transcript that exists but cannot be read, or names no single model, leaves the attempt unresolved.

**A model is inferred only without a transcript,** from the role's declaration in the definition whose hash is the one the attempt's launch record names. Never from the working files or from today's definition without that hash. No call count or cache lifetime is inferred.

**Settlement is unchanged.**

## Consequences

Earlier attempts can be priced, and the database says which models were not measured at settlement. The costs:

- A declared alias is taken to have meant today's model ID.
- Some runs stay unresolved.
- The schema version rises, so a rollback to the previous release needs its backup ([0082](0082-installations-run-owner-selected-releases.md)).

## Alternatives considered

- **Backfill in a migration.** It would read files and Git while the database is being upgraded, for every project, without the owner asking.
- **Read transcripts in the report.** They can be removed, and a report would depend on files outside the database.
- **Use the role's current model.** The role may have changed since the attempt ran.
