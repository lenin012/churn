// The index of the database code in `db/`. It only re-exports: every statement that reads or writes `<state>/churn.sqlite` is in a module there.

export { attemptByEvent, type Claim, claimAttempt, type Claimed, type StartAllowance } from "./db/attempt-claims.ts";
export {
  allowanceEndedBefore, addPiRun, attemptOrder, endedReview, failRun, finishAttempt, isLaunched, isStopped, latestReview,
  clearSetupGroup, markStopped, newestAttempt, newestPassedReport, newestPassedRun, orderTitle, type PiRun, recordResult, setAttemptGroup,
  setBaseCommit, setHeadCommit, setLaunched, setNotStarted, setPreTurn, setStarter, setTerminal, settleLost,
  settleNotStarted, settleRejected, settleStopped, settleUnbegun, stageReports, type StopCause, type Usage,
  pendingStops, unfinishedAttempts, earlierFindings, previousAttempt, reviewReport, reviewState, setLateSession, setSession,
  type DriverSession, recordDriverSession, driverSessionsOf,
} from "./db/attempts.ts";
export {
  type Db, now, openAsIs, openDb, openDbForReading, openDbToResolve, readSnapshot, SchemaMismatch, schemaVersion, transaction,
} from "./db/connection.ts";
export {
  boundGrants, confirmationById, countRetries, delegatedLandings, delegatedRepos, delegatedSubjects, type DelegatedWork,
  grantById, grantOperations, grantRows, grantWork, insertConfirmation, insertGrant, insertOperation, insertReservation,
  landedFacts, linkWork, operationById, releaseWork, reservationById, reservedBy, settleReservation,
  type StoredOperation, unfinishedWork, updateGrant, useConfirmation, workOf, targetOf, type FollowUp, pendingFollowUp,
  settleFollowUp,
} from "./db/delegation.ts";
export {
  type Event, type GateInput, insertInput, isUnsettled, isQualifyingReply, latestQualifyingReply, qualifyingReply, nextEvent, originEvent, recordDecision, settleEvent, wasDecided,
} from "./db/events.ts";
export {
  addDriverNote, type FeedbackNote, feedbackNote, feedbackNotesOf, feedbackRepos, type FeedbackRole, feedbackUse, putRunNote,
} from "./db/feedback.ts";
export {
  adrNumbersOf, type DraftFeature, type DraftOrder, type FeatureBrief, featureOf, isLanding, landingOf, oneOrderFeature,
  type ReservedAdr, setFeatureBase, setLanding, setOneOrderFeature, handIn,
} from "./db/features.ts";
export {
  applyFullFailure, applyFullPass, claimRun, endRun, fullCheckProject, fullCheckRecords, fullCheckRepos, fullRun,
  isFullRunDue, isRepairRequest, optInFullChecks, optOutFullChecks, recoverRun, type RunResult, runningFullRun,
  setPeriodRequest, setRunCommit, setRunGroup, spendLanding, unspentLandings,
} from "./db/full-runs.ts";
export {
  approveHomePatch, completeHomePatch, homePatchOf, isLastTask, proposeHomePatch, readyHomePatches,
} from "./db/home-patches.ts";
export {
  claimLeadRun, endLeadRun, heldForLead, leadRuns, passLeadRun, queueDigest, releasedOrders, setLeadWaits, unhandledOrders,
} from "./db/lead.ts";
export { alive, lock, locked, startTime, tryLock } from "./db/locks.ts";
export {
  addForemanRun, addMerge, deadMerges, fixStep, foremanRun, hasMerge, mergeDecided, type MergeFailure, type Merger,
  mergeRefusal, mergeUnderWay, newestCheckFailure, recordMergeFailure, removeForemanRun, removeMerge, restartMerge,
  setMergeChecking, unverified, blockIfIdle, mergeRecord, setMerged, settleUnlessHeld, mergeRunner,
} from "./db/merges.ts";
export {
  type DefaultLanding, defaultLanding, firstPassEvidence, type RestoredMetric, setDefaultLanding, setRestoredLanding,
  setRestoredMetric, setRestoredUsage, usageToRestore,
} from "./db/metrics.ts";
export { migrations } from "./db/migrations.ts";
export { reserveIsolatedRun, recheckIsolatedRun, startIsolatedRun, releaseIsolatedRun, isolatedCheckoutIntent,
  isolatedLaunchState, isolatedDiagnostic, formatIsolatedRecovery, isolatedRunLive } from "./db/isolated-runs.ts";
export {
  type BlockCause, blockOrder, createOrder, foremanOrder, hasOrder, hasRecords, mergedCommit, type Order, orderById,
  orderFiles, orderOfAttempt, orderPin, orderRevision, ordersInLane, type OwnerAction, type OwnerStep, type Provenance,
  repairStep, replyStep, unfinishedOrders, waitsFor, orderHistory, referencedOrderLandings, type ReferencedOrderLanding,
} from "./db/orders.ts";
export { type KeyedCommand, once, outboxAfter, outboxPage, savedResult } from "./db/outbox.ts";
export {
  addInput, approvedOwnerGate, hasOwnerGateRecord, isRevision, openOwnerGate, openRevision, ownerDirections,
  ownerRevisions, pendingOwnerGate, reopenDelegated,
} from "./db/owner-gates.ts";
export { cancelOrder, cancelTargets, HELD, holdOrder, ownerHold, releaseOrder, retireTask } from "./db/owner-stops.ts";
export {
  failedChecks, fileProof, findPass, hasPassingProof, type Proof, recordGateRun, recordPass, recordProof, requiredChecks,
} from "./db/proofs.ts";
export {
  claimTask, putBack, type QueuedCandidate, queuedCandidates, queuedStart, recheckClaim, runningFactories,
  unstartedAttempt,
} from "./db/queue.ts";
export {
  type Active, activeRows, rosterRows, traceRows, recapRecords, reportRecords, timingRecords,
} from "./db/reporting.ts";
export {
  copyRecords, dropRecords, moveRefusal, openRepos, quietRefusal, recordRepos, recordsOf, recordTables, runningRefusal,
  setWorkerHarness, type WorkerHarness, workerHarness,
} from "./db/repository-records.ts";
export {
  addAnswer, type Carrier, createRequest, type DelegatedAnswer, failRequest, finishRequest, hasRequest,
  laneDefinitionOf, refreshDraft, type Request, requestById, requestEntries, requestRevision, type RequestRow,
  requestRows, setRunner,
  storeTakenDefaults, takenDefaults, discardRequest, clearRunner,
} from "./db/requests.ts";
export {
  addPendingLanding, addRuntimeWait, dropPendingLanding, dropRuntimeWait, pendingLandings, pendingRuntimeWaits,
  type RuntimeWait, runtimeWait, runtimeWaits, runtimeWaitsAsIs, setLandingLanded, setRuntimeWaitLanded,
  setRuntimeWaitReason,
} from "./db/runtime-waits.ts";
export {
  addIntent, dropSupervised, type Intent, intentById, pendingIntents, setDue, setIntent, setSupervisionCursor,
  staleIntents, storeSupervised, type Supervised, supervisedRows, supervisionCursor, supervisionDue, addMilestone,
  addPacket, blockFacts, closePacket, milestoneRows, orderFacts, packetById, packetRows, reviveIntents, stalePackets,
  type StoredPacket,
} from "./db/supervision.ts";
export { addReviewedTask, addUnreviewedTask, addTask, blockRejected, REJECTIONS, taskRows } from "./db/tasks.ts";
export {
  grantOrder, grantTurn, groupState, joinLine, lineRepos, lineTickets, projectedLine, removeTicket, runnerLives,
  setTicketGroup, type Ticket,
} from "./db/test-line.ts";
