# Splitting `db.ts` into `db/`

## What this is

A one-off proof that the split moved declarations and changed nothing else. It is outside the product and the declared checks.

## Run it

The owner or driver runs it from the repository root; no worker in this lane has a `node` rule.

```sh
node docs/refactors/db-split/sameness.mjs --self-test                       # needs no commit
node docs/refactors/db-split/sameness.mjs --partial <baseline> <candidate>  # a commit between steps
node docs/refactors/db-split/sameness.mjs <baseline> <candidate>            # the final check
```

`--partial` accepts declarations that are still in `db.ts`. The result is recorded in the order summary with the baseline and the landed SHA, never in this file.

The self-test passes a small valid pair, then rejects each of these:

| Case | Message holds |
|---|---|
| altered query | `declaration read is altered` |
| missing declaration | `missing declaration: now` |
| duplicate declaration | `duplicate declaration: now` |
| import from the wrong module | `wrong module` |
| alias | `alias: now as clock` |
| subject imports the index | `imports the index` |
| lost index export | `index export lost: read` |
| altered migration | `the migrations are altered` |
| extra statement | `extra declaration: extra` |
| changed caller | `changed path outside the split` |
| changed assertion in the fixture test | `differs by more than the migration path` |

## Rules of a move

1. Move a declaration whole, with its comment, character for character. The only edit is a leading `export ` where another module or `db.ts` needs the name.
2. A subject module never imports `../db.ts`. It imports from the module that declares the name.
3. In `db.ts`, re-export with `export { … } from "./db/x.ts"` only names that `db.ts` exported at the start, with `type` on types. If code still in `db.ts` uses a moved name, also import it there. Remove an import when its last use goes.
4. Never re-export an internal helper from `db.ts`. Drop a helper's `export` when no other file uses it.
5. A module-level initializer uses only names of its own module, because the modules import each other in cycles.
6. Import `Event` and `Request` explicitly.
7. Order declarations in a module as they were in `db.ts`. Start each module with a one-line `//` comment that says what it holds.

## Map

- `migrations.ts`: `migrations`
- `connection.ts`: `Db`, `now`, `transaction`, `openDb`, `useWal`, `SchemaMismatch`, `openDbForReading`, `openDbToResolve`, `openAsIs`, `schemaVersion`, `readSnapshot`
- `outbox.ts`: `KeyedCommand`, `savedResult`, `once`, `OutboxName`, `addOutbox`, `addAttemptOutbox`, `outboxAfter`, `outboxPage`
- `attempt-claims.ts`: `Claim`, `Claimed`, `attemptByEvent`, `refuseCancelled`, `StartAllowance`, `allowanceRefusal`, `claimAttempt`, `insertAttempt`
- `attempts.ts`: `Usage`, `setTaskState`, `setBaseCommit`, `setTerminal`, `setHeadCommit`, `setNotStarted`, `StopCause`, `isCharged`, `isPendingStop`, `markStopped`, `isStopped`, `pendingStops`, `settleStopped`, `setAttemptGroup`, `setPreTurn`, `settleNotStarted`, `settleUnbegun`, `isDropped`, `setUsage`, `PiRun`, `addPiRun`, `recordResult`, `orderTitle`, `addEndedEvent`, `end`, `ALLOWANCE_ENDINGS`, `settleRejected`, `allowanceEndedBefore`, `finishAttempt`, `findingsOf`, `shownSummary`, `latestReview`, `newestPassedReport`, `newestPassedRun`, `stageReports`, `unfinished`, `unfinishedAttempts`, `settleLost`, `endedReview`, `newestAttempt`, `failRun`, `reviewState`, `setStarter`, `attemptOrder`, `isLaunched`, `setLaunched`, `setSession`, `previousAttempt`, `reviewReport`, `earlierFindings`
- `proofs.ts`: `Proof`, `fileProof`, `recordProof`, `recordPass`, `findPass`, `requiredChecks`, `failedChecks`, `hasPassingProof`, `recordGateRun`
- `orders.ts`: `orderOfAttempt`, `OwnerAction`, `OwnerStep`, `BlockCause`, `isOwnerInput`, `replyStep`, `repairStep`, `withStep`, `OWNER_ONLY`, `ownerStep`, `Order`, `orderById`, `orderPin`, `hasOrder`, `hasRecords`, `Provenance`, `NewOrder`, `insertOrder`, `createOrder`, `orderFiles`, `ordersInLane`, `waitsFor`, `isWaiting`, `isUnfinished`, `hasStarted`, `foremanOrder`, `blockOrder`, `block`, `mergedCommit`, `orderHistory`, `orderRevision`, `unfinishedOrders`
- `metrics.ts`: `isLegacy`, `usageToRestore`, `setRestoredUsage`, `setRestoredLanding`, `RestoredMetric`, `setRestoredMetric`, `DefaultLanding`, `setDefaultLanding`, `firstPassEvidence`, `defaultLanding`
- `features.ts`: `DraftOrder`, `ReservedAdr`, `adrNumbersOf`, `FeatureBrief`, `DraftFeature`, `landingOf`, `isLanding`, `featureOf`, `setFeatureBase`, `setLanding`, `handIn`, `setOneOrderFeature`, `oneOrderFeature`
- `lead.ts`: `queueDigest`, `digestWaits`, `dropLeadWaits`, `setLeadWaits`, `assertNoCycle`, `releasedOrders`, `unhandledOrders`, `heldForLead`, `passLeadRun`, `isWaitingForLead`, `claimLeadRun`, `leadRuns`, `endLeadRun`
- `events.ts`: `originEvent`, `insertInput`, `GateInput`, `Event`, `nextEvent`, `settleEvent`, `wasDecided`, `recordDecision`, `newestKind`
- `locks.ts`: `lock`, `locked`, `alive`, `startTime`
- `owner-gates.ts`: `addInput`, `ownerRevisions`, `isRevision`, `openRevision`, `revisionRefusal`, `pendingOwnerGate`, `answerOwnerGate`, `answeredGate`, `approvedOwnerGate`, `ownerDirections`, `hasOwnerGateRecord`, `openOwnerGate`, `ownerGateRefusal`, `reopenWithInput`, `reopenDelegated`
- `owner-stops.ts`: `isEffective`, `isHeld`, `HELD`, `heldRefusal`, `isSettled`, `retireTask`, `ownerHold`, `Resume`, `holdOrder`, `queueResume`, `dropResume`, `releaseOrder`, `cancelTargets`, `cancelOrder`
- `test-line.ts`: `Ticket`, `runnerLives`, `groupState`, `occupies`, `lineTickets`, `MERGES_AHEAD`, `hasTurn`, `grantOrder`, `projectedLine`, `grantTurn`, `lineRepos`, `joinLine`, `setTicketGroup`, `removeTicket`
- `merges.ts`: `fixStep`, `Merger`, `MergeFailure`, `newestCheckFailure`, `mergeLives`, `mergeUnderWay`, `reviewRefusal`, `mergeRefusal`, `mergeDecided`, `recordMergeFailure`, `mergeClass`, `addMerge`, `deadMerges`, `restartMerge`, `hasMerge`, `setMergeChecking`, `removeMerge`, `addForemanRun`, `removeForemanRun`, `foremanRun`, `setMerged`, `mergeRecord`, `blockIfIdle`, `settleUnlessHeld`, `unverified`
- `runtime-waits.ts`: `addPendingLanding`, `pendingLandings`, `setLandingLanded`, `dropPendingLanding`, `RuntimeWait`, `selectRuntimeWaits`, `addRuntimeWait`, `runtimeWait`, `pendingRuntimeWaits`, `runtimeWaitsAsIs`, `runtimeWaits`, `setRuntimeWaitLanded`, `dropRuntimeWait`, `setRuntimeWaitReason`
- `full-runs.ts`: `optInFullChecks`, `optOutFullChecks`, `fullCheckProject`, `runningFullRun`, `fullRun`, `fullCheckRepos`, `isFullRunDue`, `unspentLandings`, `spendLanding`, `setRunCommit`, `recoverRun`, `claimRun`, `setRunGroup`, `RunResult`, `endRun`, `applyFullPass`, `applyFullFailure`, `setPeriodRequest`, `isRepairRequest`, `fullCheckRecords`
- `home-patches.ts`: `homePatchOf`, `readyHomePatches`, `isLastTask`, `completeHomePatch`, `proposeHomePatch`, `approveHomePatch`
- `tasks.ts`: `taskRows`, `addTask`, `addReviewedTask`, `eventKind`, `REJECTIONS`, `blockRejected`, `endingRefusal`
- `queue.ts`: `putBack`, `recheckClaim`, `claimTask`, `queuedTasks`, `startable`, `queuedStart`, `QueuedCandidate`, `queuedCandidates`, `runningFactories`, `unstartedAttempt`
- `requests.ts`: `refreshDraft`, `Request`, `RequestRow`, `createRequest`, `hasRequest`, `requestById`, `takenDefaults`, `storeTakenDefaults`, `DelegatedAnswer`, `addAnswer`, `finishRequest`, `setRunner`, `failRequest`, `discardRequest`, `requestEntries`, `laneDefinitionOf`, `requestRevision`, `requestRows`
- `delegation.ts`: `reservationById`, `insertReservation`, `settleReservation`, `reservedBy`, `grantOf`, `insertGrant`, `grantById`, `boundGrants`, `updateGrant`, `StoredOperation`, `operationById`, `insertOperation`, `insertConfirmation`, `confirmationById`, `useConfirmation`, `targetOf`, `DelegatedWork`, `workOf`, `linkWork`, `delegatedSubjects`, `countRetries`, `delegatedRepos`, `grantRows`, `grantWork`, `grantOperations`, `landedFacts`, `delegatedLandings`, `releaseWork`, `unfinishedWork`
- `supervision.ts`: `supervisionCursor`, `setSupervisionCursor`, `Supervised`, `supervisedRows`, `storeSupervised`, `dropSupervised`, `staleIntents`, `addIntent`, `orderFacts`, `Intent`, `intentById`, `setIntent`, `StoredPacket`, `reviveIntents`, `addPacket`, `packetRows`, `packetById`, `closePacket`, `stalePackets`, `blockFacts`, `supervisionDue`, `pendingIntents`, `setDue`, `addMilestone`, `milestoneRows`
- `repository-records.ts`: `isMoved`, `ofMovedRepos`, `recordTables`, `recordsOf`, `moveRefusal`, `runningRefusal`, `quietRefusal`, `deleteRecords`, `movedRow`, `copyRecords`, `dropRecords`, `openRepos`, `recordRepos`
- `reporting.ts`: `rosterRows`, `traceRows`, `Active`, `activeRows`, `timingRecords`, `reportRecords`

## Sizes

Bytes of each module in `packages/cli/src/db/`, from `ls -l`. Each is under 40,000.

| Module | Bytes |
|---|---|
| `migrations.ts` | 31,662 |
| `connection.ts` | 4,546 |
| `outbox.ts` | 4,600 |
| `attempt-claims.ts` | 7,089 |
| `attempts.ts` | 26,830 |
| `proofs.ts` | 5,525 |
| `orders.ts` | 15,959 |
| `metrics.ts` | 8,526 |
| `features.ts` | 10,299 |
| `lead.ts` | 10,317 |
| `events.ts` | 3,213 |
| `locks.ts` | 1,701 |
| `owner-gates.ts` | 11,156 |
| `owner-stops.ts` | 18,581 |
| `test-line.ts` | 5,571 |
| `merges.ts` | 17,827 |
| `runtime-waits.ts` | 4,255 |
| `full-runs.ts` | 9,723 |
| `home-patches.ts` | 4,857 |
| `tasks.ts` | 9,755 |
| `queue.ts` | 11,154 |
| `requests.ts` | 10,707 |
| `delegation.ts` | 14,821 |
| `supervision.ts` | 12,037 |
| `repository-records.ts` | 9,224 |
| `reporting.ts` | 19,861 |
