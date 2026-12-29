#!/bin/sh
# Stand-in for churn: a fixed roster with every state the mods show, a request in every state, and the
# commands the dialogs run, `curate` among them.
# The mods run it when CHURN_COMMAND holds its absolute path. Each call is added to the log below.
# An order, reply, request or answer whose text says "fail" fails, as does a merge or a hand-in of an id
# that says it.
# With CHURN_STAND_IN=held, the roster is one allowance-held order with nothing running, and there is no request.
# A file $CHURN_STATE_DIR/stand-in holds the same kind of word, and changes it while Herdr runs:
#   missing     churn is not installed
#   broken      every read fails
#   empty       no factory is registered
#   quiet       orders are in progress or waiting, and nothing needs the owner
#   onboarding  also $HOME/code/docs-site, whose first order is being worked on
#   patch       also docs-site, whose patch waits for approval
dir="$(cd "$(dirname "$0")" && pwd)"
log="${TMPDIR:-/tmp}/churn-stand-in.log"
mode="$CHURN_STAND_IN"
if [ -f "$CHURN_STATE_DIR/stand-in" ]; then mode="$(cat "$CHURN_STATE_DIR/stand-in")"; fi
{ printf 'churn'; printf " '%s'" "$@"; echo; } >>"$log"
# The time of the first call, kept so that a record reads the same until something changes it: the mods refuse a
# write to a record that changed since the owner saw it. Delete the file to start again.
stamp="${CHURN_STATE_DIR:-${TMPDIR:-/tmp}}/churn-stand-in.start"
if [ ! -f "$stamp" ]; then
  mkdir -p "$(dirname "$stamp")"
  date -u +%Y-%m-%dT%H:%M:%SZ >"$stamp.$$"
  # A link is made by one of several calls at once, and whole.
  ln "$stamp.$$" "$stamp" 2>/dev/null
  rm -f "$stamp.$$"
fi
start="$(cat "$stamp")"
# The start of that minute.
minute="${start%??Z}00Z"
# An order whose queued worker the allowance holds, with a reading that names its reset.
allowance_held="$(cat <<EOF
{"order":"churn/allowance-held","slug":"allowance-held","title":"Waits for the Claude allowance","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"allowanceHold":{"role":"implementer","provider":"claude","window":"weekly_all","usedPercent":96,"readAt":"$start","until":"2027-01-01T14:00:00Z"},"branch":"churn/allowance-held","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"waiting","attempts":[],"proofs":[]}]}
EOF
)"
# `timing <id>`: one order's, from test/timing.json. `timing-slow` and `timing-broken` change only it.
if [ "$1" = timing ] && [ "$mode" != missing ] && [ "$mode" != broken ]; then
  case "$mode" in
    timing-slow) sleep 8 ;;
    timing-broken) echo "stand-in: no timing" >&2; exit 1 ;;
  esac
  cat "$dir/timing.json"
  exit
fi
# `report`: the fixtures of test/report. `costs-slow`, `costs-old`, `costs-empty` and `costs-partial` change only it.
if [ "$1" = report ] && [ "$mode" != missing ] && [ "$mode" != broken ]; then
  # report --repo <repo> --days <n> --json
  days="$5"
  if [ "$days" = 30 ]; then days=7; elif [ "$days" = 60 ]; then days=14; fi
  case "$mode" in
    costs-slow) sleep 30 ;;
    costs-old) echo '{"overall":{}}'; exit ;;
    costs-empty) days="empty-$days" ;;
    costs-partial) days="partial-$days" ;;
  esac
  cat "$dir/report/$days.json"
  exit
fi
case "$mode" in
  missing) exit 127 ;;
  broken) echo "stand-in: the records database cannot be opened" >&2; exit 1 ;;
  empty)
    case "$1 $2" in
      "factories --json") echo '{"factories":[]}'; exit ;;
      "roster --json") echo '{"repos":[]}'; exit ;;
      "curate list") echo '{"requests":[]}'; exit ;;
    esac ;;
  quiet)
    work() {
      printf '{"order":"churn/%s","slug":"%s","title":"%s","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"branch":"churn/%s","updatedAt":"%s","tasks":[{"n":1,"role":"%s","state":"%s","attempts":[%s],"proofs":[]}]}' \
        "$1" "$1" "$2" "$1" "$start" "$3" "$4" "$5"
    }
    now() { printf '{"attempt":"%s","terminal":null,"result":"running","outcome":null,"summary":null,"changedLines":null,"minutes":30,"startedAt":"%s","endedAt":null,"headCommit":null}' "$1" "$start"; }
    case "$1 $2" in
      "factories --json") echo '{"factories":[{"repo":"/tmp/demo/churn","name":"churn"}]}'; exit ;;
      "curate list") echo '{"requests":[]}'; exit ;;
      "roster --json")
        printf '{"repos":[{"repo":"/tmp/demo/churn","name":"churn","running":4,"orders":[%s,%s,%s,%s]}]}\n' \
          "$(work requeue "Requeue jobs when a send fails" implementer running "$(now a)")" \
          "$(work loader "Drop the old config loader" reviewer running "$(now b)")" \
          "$(work login "Fix the flaky login test" tester-fixer running "$(now c)")" \
          "$(work export "Export the roster" planner running "$(now d)")"
        exit ;;
    esac ;;
esac
# A repository that is being onboarded, for the last two modes.
docs="$HOME/code/docs-site"
docs_factory=
docs_orders=
if [ "$mode" = onboarding ] || [ "$mode" = patch ]; then
  docs_factory=",{\"repo\":\"$docs\",\"name\":\"docs-site\"}"
  if [ "$mode" = onboarding ]; then
    adapt='"state":"open","mergedCommit":null,"tasks":[{"n":1,"role":"implementer","state":"running","attempts":[{"attempt":"adapt/implementer/1","terminal":null,"result":"running","outcome":null,"summary":null,"changedLines":null,"minutes":30,"startedAt":"'$start'","endedAt":null,"headCommit":null}],"proofs":[]}]'
  else
    adapt='"state":"merged","mergedCommit":"3e1f9ab","homePatch":true,"tasks":[]'
  fi
  docs_orders=",{\"repo\":\"$docs\",\"name\":\"docs-site\",\"running\":1,\"orders\":[{\"order\":\"docssite/adapt-the-factory\",\"slug\":\"adapt-the-factory\",\"title\":\"Adapt the factory to this repository\",\"mergeable\":false,\"reason\":null,\"branch\":\"churn/adapt-the-factory\",\"updatedAt\":\"$start\",$adapt}]}"
fi
draft_pause=$(cat <<'EOF'
{"kind":"feature","feature":{
   "title":"Pause and resume a factory",
   "need":"The owner cannot stop new attempts from starting without stopping the ones already under way.",
   "evidence":[{"claim":"The churn command has no way to pause.","file":"packages/cli/src/cli.ts","quote":"switch (command) {"}],
   "decisions":{"follows":["0032"],"needs_adr":"Where a paused factory is recorded."},
   "assumptions":[
    {"field":"slices.s2","text":"A paused factory lets running attempts finish.","kind":"behavior"},
    {"field":"need","text":"Pausing is for one repository, not for all of them.","kind":"behavior"}
   ],
   "decided":[],
   "slices":[
    {"id":"s1","title":"Record that a factory is paused","kind":"feat","change":"Keep a paused flag in the state directory.","outcome":"A factory stays paused across restarts.","proof":{"check":"test","where":"packages/journal/test/pause.test.ts","shows":"The flag is read back after it is written."},"touches":[],"adds":["packages/journal/src/pause.ts","packages/journal/test/pause.test.ts"],"after":[]},
    {"id":"s2","title":"Start no attempts while paused","kind":"feat","change":"Make the worker read the paused flag before it starts each attempt, leave the attempts already under way alone so that they can finish and report, and pick up the waiting tasks in their old order once the factory is resumed.","outcome":"No attempt starts while the factory is paused.","proof":{"check":"test","where":"packages/cli/test/start.test.ts","shows":"A waiting task stays waiting while the factory is paused."},"touches":["packages/cli/src/start.ts","packages/cli/test/start.test.ts"],"adds":[],"after":["s1"]},
    {"id":"s3","title":"Add the pause and resume commands","kind":"feat","change":"Add churn pause and churn resume.","outcome":"The owner can pause and resume a factory from the terminal.","proof":{"check":"command","where":"churn pause && churn resume","shows":"Both commands exit 0."},"touches":["packages/cli/src/cli.ts"],"adds":[],"after":["s1","s2"]}
   ]
  },"at":"2026-01-08T12:15:00.000Z"}
EOF
)
draft_roster=$(cat <<'EOF'
{"kind":"order","order":{
   "title":"Refuse an empty roster name",
   "kind":"fix",
   "need":"A roster with an empty name is accepted and shows as a blank row.",
   "evidence":[{"claim":"The name is read without a check.","file":"src/roster.ts","quote":"const name = entry.name;"}],
   "outcome":[{"id":"o1","text":"A roster with an empty name is refused with a message."}],
   "acceptance":[{"outcome":"o1","check":"test","where":"test/roster.test.ts","shows":"Reading an empty name throws."}],
   "scope":{"change":["src/roster.ts","test/roster.test.ts"],"add":[],"leave":[]},
   "decisions":{"follows":[],"needs_adr":null},
   "assumptions":[{"field":"outcome.o1","text":"A name of only spaces counts as empty.","kind":"behavior"}],
   "decided":[]
  },"at":"2026-01-07T12:08:00.000Z"}
EOF
)
asked_export=$(cat <<'EOF'
[
  {"field":"public_name","question":"What should the command be called?","options":["churn export","churn roster --csv","A flag on the command that already prints the roster, so that there is no new command to learn or to document"],"default":"churn export","blocks":true},
  {"field":"behavior","question":"Should merged orders be included?","options":["Yes","No"],"default":"No","blocks":false}
 ]
EOF
)
draft_retries=$(cat <<'EOF'
{"kind":"order","order":{
   "title":"Limit check retries",
   "kind":"feat",
   "need":"A check that keeps failing is retried without end.",
   "evidence":[{"claim":"A failed check is run again.","file":"packages/cli/src/start.ts","quote":"for (;;) {"}],
   "outcome":[
    {"id":"o1","text":"A check runs at most three times for one task."},
    {"id":"o2","text":"A task whose check fails three times is blocked, with the check's name as the reason."}
   ],
   "acceptance":[
    {"outcome":"o1","check":"test","where":"packages/cli/test/retries.test.ts","shows":"A fourth run is never started."},
    {"outcome":"o2","check":"test","where":"packages/cli/test/retries.test.ts","shows":"The order is blocked and names the check."}
   ],
   "scope":{"change":["packages/cli/src/start.ts"],"add":["packages/cli/test/retries.test.ts"],"leave":["packages/contracts/**"]},
   "decisions":{"follows":["0032"],"needs_adr":null},
   "assumptions":[{"field":"outcome.o1","text":"Three runs is the limit.","kind":"behavior"}],
   "decided":[]
  },"at":"2026-01-03T12:10:00.000Z"}
EOF
)
requests() {
  cat <<EOF
{"requests":[
{"request":"00000000-0000-0000-0000-000000000008","repo":"/tmp/demo/no-orders","name":"no-orders","text":"Let me see, for each repository, which checks fail most often, how long each one takes, and whether a failure was fixed by the next attempt or needed me.\nA table is enough.","state":"running","reason":null,"createdAt":"$minute","updatedAt":"$minute","entries":[]},
{"request":"00000000-0000-0000-0000-000000000006","repo":"/tmp/demo/churn","name":"churn","text":"Let me pause a factory and resume it later.","state":"drafted","reason":null,"createdAt":"2026-01-08T12:00:00.000Z","updatedAt":"2026-01-08T12:15:00.000Z","entries":[$draft_pause],"revision":"v1","draft":$draft_pause},
{"request":"00000000-0000-0000-0000-00000000fail","repo":"/tmp/demo/other","name":"other","text":"Refuse an empty roster name.","state":"drafted","reason":null,"createdAt":"2026-01-07T12:00:00.000Z","updatedAt":"2026-01-07T12:08:00.000Z","entries":[$draft_roster],"revision":"v1","draft":$draft_roster},
{"request":"00000000-0000-0000-0000-000000000007","repo":"/tmp/demo/churn","name":"churn","text":"Keep the logs of failed checks.","state":"handed_in","reason":null,"createdAt":"2026-01-06T12:00:00.000Z","updatedAt":"2026-01-06T12:30:00.000Z","entries":[
 {"kind":"feature","feature":{
   "title":"Keep the logs of failed checks",
   "need":"The log of a failed check is gone by the time the owner looks for it.",
   "evidence":[{"claim":"A proof records the path of its log.","file":"packages/contracts/src/index.ts","quote":"logPath: string;"}],
   "decisions":{"follows":[],"needs_adr":null},
   "assumptions":[],
   "decided":[],
   "slices":[
    {"id":"s1","title":"Write check logs to the state directory","kind":"feat","change":"Save each log under the state directory.","outcome":"A log is still there after its worktree is removed.","proof":{"check":"test","where":"packages/journal/test/logs.test.ts","shows":"The log is read after the worktree is gone."},"touches":[],"adds":["packages/journal/src/logs.ts","packages/journal/test/logs.test.ts"],"after":[]},
    {"id":"s2","title":"Point each proof at the kept log","kind":"feat","change":"Record the kept log's path in the proof.","outcome":"The path in a proof opens the kept log.","proof":{"check":"inspect","where":"packages/cli/src/start.ts","shows":"The proof takes its path from the kept log."},"touches":["packages/cli/src/start.ts"],"adds":[],"after":["s1"]}
   ]
  },"at":"2026-01-06T12:20:00.000Z"}
]},
{"request":"00000000-0000-0000-0000-000000000005","repo":"/tmp/demo/churn","name":"churn","text":"Show how long each attempt took.","state":"running","reason":null,"createdAt":"2026-01-05T12:00:00.000Z","updatedAt":"$minute","entries":[]},
{"request":"00000000-0000-0000-0000-000000000004","repo":"/tmp/demo/other","name":"other","text":"Add a way to export the roster, so that I can open it in a spreadsheet and send it to the people who plan the week without copying rows out of the terminal by hand.\nIt must keep **every column** the roster shows, in the same order, and name them in a first line.\nUse the reader behind \`churn roster --json\` rather than a second one.\n\nWhat I do today:\n1. run the command\n2. select the rows\n3. paste them into a sheet\n4. fix the columns by hand\n\nKeep it small.","state":"asked","reason":null,"createdAt":"2026-01-04T12:00:00.000Z","updatedAt":"2026-01-04T12:05:00.000Z","entries":[{"kind":"questions","questions":$asked_export,"at":"2026-01-04T12:05:00.000Z"}],"revision":"v1","questions":$asked_export},
{"request":"00000000-0000-0000-0000-000000000003","repo":"/tmp/demo/churn","name":"churn","text":"Limit how many times a check is retried.","state":"drafted","reason":null,"createdAt":"2026-01-03T12:00:00.000Z","updatedAt":"2026-01-03T12:10:00.000Z","entries":[$draft_retries],"revision":"v1","draft":$draft_retries},
{"request":"00000000-0000-0000-0000-000000000002","repo":"/tmp/demo/other","name":"other","text":"Make it faster.","state":"failed","reason":"the curator ended without a draft or a question","createdAt":"2026-01-02T12:00:00.000Z","updatedAt":"2026-01-02T12:03:00.000Z","entries":[],"revision":"v1"},
{"request":"00000000-0000-0000-0000-000000000001","repo":"/tmp/demo/churn","name":"churn","text":"Fix the typo in the README.","state":"handed_in","reason":null,"createdAt":"2026-01-01T12:00:00.000Z","updatedAt":"2026-01-01T12:20:00.000Z","entries":[
 {"kind":"order","order":{"title":"Fix the README typo"},"at":"2026-01-01T12:08:00.000Z"}
]}
]}
EOF
}
case "$1" in
  factories)
    printf '{"factories":[{"repo":"/tmp/demo/churn","name":"churn"},{"repo":"/tmp/demo/other","name":"other"}%s]}\n' "$docs_factory"
    exit ;;
  driver-floor)
    if [ "$mode" = held ]; then echo '{"requests":[]}'; exit; fi
    requests
    exit ;;
  order | say)
    for file; do :; done
    sed 's/^/    | /' "$file" >>"$log"
    echo >>"$log"
    case "$1 $2" in
      "say churn/owner-"*)
        printf 'work order %s waits for your merge, and a reply is no approval: run `churn merge %s`\n' "$2" "$2" >&2
        exit 1 ;;
    esac
    if grep -q fail "$file"; then echo "stand-in: $1 failed, as the text asked" >&2; exit 1; fi
    if [ "$1" = order ]; then echo '{"order":"churn/demo","slug":"demo","event":"input:00000000-0000-0000-0000-000000000000"}'; fi
    exit ;;
  merge)
    case "$2" in *fail*) echo "stand-in: merge refused, as the id asked" >&2; exit 1 ;; esac
    printf '{"order":"%s","slug":"%s"}\n' "$2" "${2#churn/}"
    exit ;;
  curate)
    case "$2" in
      new | answer)
        for file; do :; done
        sed 's/^/    | /' "$file" >>"$log"
        echo >>"$log"
        if grep -q fail "$file"; then echo "stand-in: curate $2 failed, as the text asked" >&2; exit 1; fi
        id=00000000-0000-0000-0000-000000000000
        if [ "$2" = answer ]; then id="$3"; fi
        printf '{"request":"%s"}\n' "$id"
        exit ;;
      hand-in)
        case "$3" in *fail*) echo "stand-in: hand-in refused, as the id asked" >&2; exit 1 ;; esac
        printf '{"request":"%s","orders":[{"order":"churn/demo","slug":"demo"}]}\n' "$3"
        exit ;;
      list)
        if [ "$mode" = held ]; then echo '{"requests":[]}'; exit; fi
        requests
        exit ;;
      *)
        echo "stand-in: unknown command: curate $2" >&2
        exit 1 ;;
    esac ;;
esac
if [ "$mode" = held ]; then
  printf '{"repos":[{"repo":"/tmp/demo/other","name":"other","running":0,"orders":[\n%s]}]}\n' "$allowance_held"
  exit
fi
cat <<EOF
{"repos":[
{"repo":"/tmp/demo/churn","name":"churn","running":3,"features":[
 {"feature":"00000000-0000-0000-0000-00000000000a","title":"Pause and resume a factory","order":"churn/pause","linePlace":null,"landed":null,"task":{"n":1,"role":"tester-fixer","state":"waiting"},
  "slices":[{"order":"churn/pause-flag","landed":"a1b2c3d"},{"order":"churn/pause-start","landed":null}]},
 {"feature":"00000000-0000-0000-0000-00000000000b","title":"Keep the logs of failed checks","order":"churn/logs","linePlace":2,"landed":null,"task":{"n":1,"role":"verifier","state":"passed"},
  "slices":[{"order":"churn/logs-write","landed":"b2c3d4e"}]},
 {"feature":"00000000-0000-0000-0000-00000000000c","title":"Limit check retries","order":"churn/retries","linePlace":1,"landed":null,"task":{"n":1,"role":"tester-fixer","state":"passed"},
  "slices":[{"order":"churn/retries-count","landed":"c3d4e5f"}]}],
"orders":[
 {"order":"churn/retries","slug":"retries","title":"Finish limiting check retries","state":"open","mergeable":false,"queued":true,"linePlace":1,"mergedCommit":null,"reason":null,"branch":"churn/retries","updatedAt":"$start","merge":{"askedAt":"$minute","doing":"checking","by":"foreman"},
  "tasks":[{"n":1,"role":"tester-fixer","state":"passed","attempts":[],"proofs":[]}]},
 {"order":"churn/retries-count","slug":"retries-count","title":"Count the runs of a check","state":"merged","mergeable":false,"mergedCommit":"c3d4e5f","reason":null,"branch":"churn/retries-count","updatedAt":"$start","tasks":[]},
 {"order":"churn/pause","slug":"pause","title":"Finish pause and resume","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"branch":"churn/pause","updatedAt":"$start",
  "tasks":[{"n":1,"role":"tester-fixer","state":"waiting","attempts":[],"proofs":[]}]},
 {"order":"churn/pause-start","slug":"pause-start","title":"Start no attempts while paused","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"branch":"churn/pause-start","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"running",
    "attempts":[{"attempt":"pause-start/implementer/1","terminal":"t15","result":"running","outcome":null,"summary":null,"changedLines":null,"minutes":30,"startedAt":"$start","endedAt":null,"headCommit":null}],
    "proofs":[]}]},
 {"order":"churn/pause-flag","slug":"pause-flag","title":"Record that a factory is paused","state":"merged","mergeable":false,"mergedCommit":"a1b2c3d","reason":null,"branch":"churn/pause-flag","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[],"proofs":[]},
   {"n":2,"role":"reviewer","state":"passed","attempts":[],"proofs":[]}]},
 {"order":"churn/logs","slug":"logs","title":"Finish keeping the logs","state":"open","mergeable":false,"queued":true,"linePlace":2,"mergedCommit":null,"reason":null,"branch":"churn/logs","updatedAt":"$start","merge":{"askedAt":"$minute","doing":"waiting","by":"foreman"},
  "tasks":[{"n":1,"role":"verifier","state":"passed","attempts":[],"proofs":[]}]},
 {"order":"churn/logs-write","slug":"logs-write","title":"Write check logs to the state directory","state":"merged","mergeable":false,"mergedCommit":"b2c3d4e","reason":null,"branch":"churn/logs-write","updatedAt":"2026-12-18T12:00:00Z","tasks":[]},
 {"order":"churn/retry-docs","slug":"retry-docs","title":"Tidy the retry docs","state":"merged","mergeable":false,"mergedCommit":"1f2e3d4","reason":null,"branch":"churn/retry-docs","updatedAt":"2026-12-16T09:00:00Z","tasks":[]},
 {"order":"churn/config-keys","slug":"config-keys","title":"Rename two config keys","state":"merged","mergeable":false,"mergedCommit":"1f2e3d4","reason":null,"branch":"churn/config-keys","updatedAt":"2026-12-15T09:00:00Z","tasks":[]},
 {"order":"churn/spinner-size","slug":"spinner-size","title":"Shrink the header spinner","state":"merged","mergeable":false,"mergedCommit":"1f2e3d4","reason":null,"branch":"churn/spinner-size","updatedAt":"2026-12-14T09:00:00Z","tasks":[]},
 {"order":"churn/flaky-login","slug":"flaky-login","title":"Fix the flaky login test","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"branch":"churn/flaky-login","updatedAt":"$start",
  "tasks":[{"n":1,"role":"tester-fixer","state":"running",
    "attempts":[{"attempt":"flaky-login/tester-fixer/1","terminal":"t19","result":"running","outcome":null,"summary":null,"changedLines":null,"minutes":30,"startedAt":"$start","endedAt":null,"headCommit":null}],
    "proofs":[]}]},
 {"order":"churn/old-loader","slug":"old-loader","title":"Keep the old config loader","state":"cancelled","mergeable":false,"mergedCommit":null,"reason":null,"branch":"churn/old-loader","updatedAt":"2026-12-13T09:00:00Z","tasks":[]},
 {"order":"churn/rate-limit","slug":"rate-limit","title":"Rate-limit the webhook receiver","state":"blocked","mergeable":false,"mergedCommit":null,"reason":"the check rate-limit failed three times in a row","ownerAction":{"kind":"reply"},"branch":"churn/rate-limit-the-webhook-receiver","updatedAt":"$start",
  "tasks":[{"n":1,"role":"planner","state":"passed","attempts":[{"attempt":"rate-limit/planner/1","terminal":"t1","result":"reported","outcome":"done","summary":"Planned one slice.","changedLines":0,"minutes":30,"startedAt":"2026-12-26T08:31:00Z","endedAt":"2026-12-26T08:37:00Z","headCommit":null}],"proofs":[]},
   {"n":2,"role":"implementer","state":"passed","attempts":[{"attempt":"rate-limit/implementer/1","terminal":"t2","result":"reported","outcome":"done","summary":"Added the limiter.","changedLines":61,"minutes":30,"startedAt":"2026-12-26T08:40:00Z","endedAt":"2026-12-26T08:58:00Z","headCommit":"8c1d2e3"}],"proofs":[]},
   {"n":3,"role":"reviewer","state":"passed","attempts":[{"attempt":"rate-limit/reviewer/1","terminal":"t3","result":"reported","outcome":"done","summary":"Approved.","changedLines":0,"minutes":30,"startedAt":"2026-12-26T09:00:00Z","endedAt":"2026-12-26T09:06:00Z","headCommit":null}],"proofs":[]},
   {"n":4,"role":"tester-fixer","state":"failed","attempts":[{"attempt":"rate-limit/tester-fixer/1","terminal":"t4","result":"reported","outcome":"blocked","summary":"The limit is never applied to the webhook route.","changedLines":4,"minutes":30,"startedAt":"2026-12-26T09:36:00Z","endedAt":"2026-12-26T09:49:00Z","headCommit":"9d4e5f6"}],
    "proofs":[
     {"name":"lint","passed":true,"timedOut":false,"commit":"9d4e5f6","ranAt":"2026-12-26T09:45:00Z","logPath":"$dir/failed-check.txt"},
     {"name":"unit","passed":true,"timedOut":false,"commit":"9d4e5f6","ranAt":"2026-12-26T09:46:00Z","logPath":"$dir/failed-check.txt"},
     {"name":"rate-limit","passed":false,"timedOut":false,"commit":"9d4e5f6","ranAt":"2026-12-26T09:47:00Z","logPath":"$dir/failed-rate-limit.txt"}]}]},
 {"order":"churn/docs-home","slug":"docs-home","title":"Describe the queue in the project home","state":"merged","mergeable":false,"mergedCommit":"5b6c7d8","reason":null,"homePatch":true,"branch":"churn/docs-home","updatedAt":"$start","tasks":[]},
 {"order":"churn/just-in","slug":"just-in","title":"Just handed in","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"branch":"churn/just-in","updatedAt":"$minute","foreman":{"askedAt":"$minute"},"tasks":[]},
 {"order":"churn/waiting","slug":"waiting","title":"Waits for two others","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"branch":"churn/waiting","updatedAt":"$start","tasks":[],
  "waitsFor":[{"order":"churn/outcome-line","slug":"outcome-line","title":"Accept an outcome line in bold","state":"open","reason":"Both change how a report is parsed."},
   {"order":"churn/slow-checks","slug":"slow-checks","title":"Stop a check at its limit","state":"blocked","reason":null}]},
 {"order":"churn/checking","slug":"checking","title":"Checks under way","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"branch":"churn/checking","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"running",
    "attempts":[{"attempt":"checking/implementer/1","terminal":"t8","result":"reported","outcome":"done","summary":"Added the limit.","changedLines":9,"minutes":30,"startedAt":"$start","endedAt":"$start","headCommit":"b31d0aa"}],
    "proofs":[]}]},
 {"order":"churn/outcome-line","slug":"outcome-line","title":"Accept an outcome line in bold","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"branch":"churn/outcome-line","updatedAt":"$start","foreman":{"askedAt":"$minute"},"merge":{"askedAt":"$minute","doing":"waiting","by":"foreman"},"mergeFailure":{"cause":"check","at":"2026-12-24T12:00:00Z"},
  "tasks":[
   {"n":1,"role":"implementer","state":"passed",
    "attempts":[
     {"attempt":"outcome-line/implementer/1","terminal":"t1","result":"no_report","outcome":null,"summary":null,"changedLines":0,"minutes":30,"startedAt":"2026-12-24T10:00:00Z","endedAt":"2026-12-24T10:12:00Z","headCommit":null},
     {"attempt":"outcome-line/implementer/2","terminal":"t2","result":"reported","outcome":"done","summary":"Accepted **bold** and \`code\` outcome lines.\nAdded two tests.","changedLines":14,"minutes":30,"startedAt":"2026-12-24T11:00:00Z","endedAt":"2026-12-24T11:09:00Z","headCommit":"e74475a"}],
    "proofs":[{"name":"typecheck","passed":true,"timedOut":false,"commit":"e74475a","ranAt":"2026-12-24T11:10:00Z","logPath":"$dir/failed-check.txt"}]},
   {"n":2,"role":"reviewer","state":"running",
    "attempts":[{"attempt":"outcome-line/reviewer/1","terminal":"t3","result":"running","outcome":null,"summary":null,"changedLines":null,"minutes":30,"startedAt":"$start","endedAt":null,"headCommit":null}],
    "proofs":[]},
   {"n":3,"role":"verifier","state":"waiting","attempts":[],"proofs":[]}]},
 {"order":"churn/slow-checks","slug":"slow-checks","title":"Stop a check at its limit","state":"blocked","mergeable":false,"mergedCommit":null,"reason":"the tests fail twice in a row","ownerAction":{"kind":"reply"},"branch":"churn/slow-checks","updatedAt":"$start","foreman":{"askedAt":"$minute"},"merge":{"askedAt":"$minute","doing":"checking","by":"owner"},
  "tasks":[{"n":1,"role":"implementer","state":"failed",
    "attempts":[
     {"attempt":"slow-checks/implementer/1","terminal":"t4","result":"over_minutes","outcome":null,"summary":null,"changedLines":3,"minutes":1,"startedAt":"2026-12-23T09:00:00Z","endedAt":"2026-12-23T09:01:00Z","headCommit":null},
     {"attempt":"slow-checks/implementer/2","terminal":"t5","result":"over_diff","outcome":null,"summary":null,"changedLines":900,"minutes":30,"startedAt":"2026-12-23T10:00:00Z","endedAt":"2026-12-23T10:20:00Z","headCommit":null},
     {"attempt":"slow-checks/implementer/3","terminal":"t6","result":"reported","outcome":"done","summary":"Done, but a test still fails.","changedLines":22,"minutes":30,"startedAt":"2026-12-23T11:00:00Z","endedAt":"2026-12-23T11:15:00Z","headCommit":"98ad7cc"}],
    "proofs":[
     {"name":"typecheck","passed":true,"timedOut":false,"commit":"98ad7cc","ranAt":"2026-12-23T11:16:00Z","logPath":"$dir/failed-check.txt"},
     {"name":"test","passed":false,"timedOut":false,"commit":"98ad7cc","ranAt":"2026-12-23T11:17:00Z","logPath":"$dir/failed-check.txt"},
     {"name":"slow","passed":false,"timedOut":true,"commit":"98ad7cc","ranAt":"2026-12-23T11:18:00Z","logPath":"$dir/no-such.log"}]}]}]},
{"repo":"/tmp/demo/other","name":"other","running":1,"orders":[
 $allowance_held,
 {"order":"churn/allowance-unknown","slug":"allowance-unknown","title":"Waits for an allowance with no known reset","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"allowanceHold":{"role":"implementer","provider":"claude","window":"session","usedPercent":null,"readAt":null,"until":null},"branch":"churn/allowance-unknown","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"waiting","attempts":[],"proofs":[]}]},
 {"order":"churn/held-allowance","slug":"held-allowance","title":"Held by hand and by the allowance","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"ownerAction":{"kind":"release"},"hold":{"by":"owner","at":"$start","until":null},"allowanceHold":{"role":"implementer","provider":"claude","window":"weekly_scoped","usedPercent":98,"readAt":"$start","until":"2027-01-01T14:00:00Z"},"branch":"churn/held-allowance","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"waiting","attempts":[],"proofs":[]}]},
 {"order":"churn/held-manual","slug":"held-manual","title":"Held by hand","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"ownerAction":{"kind":"release"},"hold":{"by":"owner","at":"$start","until":null},"branch":"churn/held-manual","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"waiting",
    "attempts":[{"attempt":"held-manual/implementer/1","terminal":"t16","result":"stopped","stoppedBy":"hold","outcome":null,"summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-12-22T10:00:00Z","endedAt":"2026-12-22T10:05:00Z","headCommit":null}],
    "proofs":[]}]},
 {"order":"churn/held-blocked","slug":"held-blocked","title":"Blocked and held until another merges","state":"blocked","mergeable":false,"mergedCommit":null,"reason":"the tests fail twice in a row. \`churn release churn/held-blocked\`","ownerAction":{"kind":"release"},"hold":{"by":"owner","at":"2026-12-22T11:00:00Z","until":"churn/ready-one"},"branch":"churn/held-blocked","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"failed","attempts":[],"proofs":[]}]},
 {"order":"churn/held-unsatisfied","slug":"held-unsatisfied","title":"Held until a cancelled order","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"ownerAction":{"kind":"release"},"hold":{"by":"owner","at":"$start","until":"churn/cancelled-one"},"branch":"churn/held-unsatisfied","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[],"proofs":[]}]},
 {"order":"churn/held-stopping","slug":"held-stopping","title":"Held, its attempt still stopping","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"ownerAction":{"kind":"release"},"hold":{"by":"owner","at":"$start","until":null},"branch":"churn/held-stopping","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"running",
    "attempts":[{"attempt":"held-stopping/implementer/1","terminal":"t17","result":"stopped","stoppedBy":"hold","outcome":null,"summary":null,"changedLines":null,"minutes":30,"startedAt":"$start","endedAt":null,"headCommit":null}],
    "proofs":[]}]},
 {"order":"churn/ready-one","slug":"ready-one","title":"An order ready to merge","state":"open","mergeable":true,"mergedCommit":null,"reason":null,"branch":"churn/ready-one","updatedAt":"$start","foreman":{"askedAt":"$minute"},
  "tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[],"proofs":[]}]},
 {"order":"churn/conflict-gap","slug":"conflict-gap","title":"A conflict, no fix yet","state":"open","mergeable":true,"mergedCommit":null,"reason":null,"branch":"churn/conflict-gap","updatedAt":"2026-12-21T10:00:00Z","mergeFailure":{"cause":"conflict","at":"2026-12-21T10:00:00Z"},
  "tasks":[{"n":1,"role":"implementer","state":"passed",
    "attempts":[{"attempt":"conflict-gap/implementer/1","terminal":"t9","result":"reported","outcome":"done","summary":"Added the column.","changedLines":8,"minutes":30,"startedAt":"2026-12-21T09:00:00Z","endedAt":"2026-12-21T09:10:00Z","headCommit":"1a2b3c4"}],
    "proofs":[]}]},
 {"order":"churn/check-gap","slug":"check-gap","title":"A failed check, no fix yet","state":"open","mergeable":true,"mergedCommit":null,"reason":null,"branch":"churn/check-gap","updatedAt":"2026-12-21T11:00:00Z","foreman":{"askedAt":"$minute"},"mergeFailure":{"cause":"check","at":"2026-12-21T11:00:00Z"},
  "tasks":[{"n":1,"role":"implementer","state":"passed",
    "attempts":[{"attempt":"check-gap/implementer/1","terminal":"t10","result":"reported","outcome":"done","summary":"Renamed the flag.","changedLines":6,"minutes":30,"startedAt":"2026-12-21T10:00:00Z","endedAt":"2026-12-21T10:08:00Z","headCommit":"2b3c4d5"}],
    "proofs":[]}]},
 {"order":"churn/conflict-fixed","slug":"conflict-fixed","title":"A conflict, fixed","state":"open","mergeable":true,"mergedCommit":null,"reason":null,"branch":"churn/conflict-fixed","updatedAt":"2026-12-21T12:30:00Z","mergeFailure":{"cause":"conflict","at":"2026-12-21T12:00:00Z"},
  "tasks":[{"n":1,"role":"implementer","state":"passed",
    "attempts":[{"attempt":"conflict-fixed/implementer/1","terminal":"t11","result":"reported","outcome":"done","summary":"Added the sort.","changedLines":12,"minutes":30,"startedAt":"2026-12-21T11:00:00Z","endedAt":"2026-12-21T11:12:00Z","headCommit":"3c4d5e6"}],
    "proofs":[]},
   {"n":2,"role":"implementer","state":"passed",
    "attempts":[{"attempt":"conflict-fixed/implementer/2","terminal":"t12","result":"reported","outcome":"done","summary":"Resolved the conflict.","changedLines":4,"minutes":30,"startedAt":"2026-12-21T12:10:00Z","endedAt":"2026-12-21T12:30:00Z","headCommit":"4d5e6f7"}],
    "proofs":[]}]},
 {"order":"churn/check-fixed","slug":"check-fixed","title":"A failed check, fixed","state":"open","mergeable":true,"mergedCommit":null,"reason":null,"branch":"churn/check-fixed","updatedAt":"2026-12-21T14:30:00Z","mergeFailure":{"cause":"check","at":"2026-12-21T14:00:00Z"},
  "tasks":[{"n":1,"role":"implementer","state":"passed",
    "attempts":[{"attempt":"check-fixed/implementer/1","terminal":"t13","result":"reported","outcome":"done","summary":"Added the filter.","changedLines":15,"minutes":30,"startedAt":"2026-12-21T13:00:00Z","endedAt":"2026-12-21T13:15:00Z","headCommit":"5e6f7a8"}],
    "proofs":[]},
   {"n":2,"role":"implementer","state":"passed",
    "attempts":[{"attempt":"check-fixed/implementer/2","terminal":"t14","result":"reported","outcome":"done","summary":"Fixed the failing test.","changedLines":3,"minutes":30,"startedAt":"2026-12-21T14:10:00Z","endedAt":"2026-12-21T14:30:00Z","headCommit":"6f7a8b9"}],
    "proofs":[]}]},
 {"order":"churn/owner-paths","slug":"owner-paths","title":"Protected paths, for the owner to merge","state":"blocked","mergeable":true,"mergedCommit":null,"reason":"merge: changes protected paths AGENTS.md, .factory/stages/a, b.md; only the owner merges it. Read the change with \`git -C '/tmp/demo/other' diff 'main...churn/owner-paths'\`, then run \`churn merge churn/owner-paths\`","ownerAction":{"kind":"merge","protectedPaths":["AGENTS.md",".factory/stages/a, b.md"]},"branch":"churn/owner-paths","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[],"proofs":[]}]},
 {"order":"churn/owner-unproved","slug":"owner-unproved","title":"No check, for the owner to merge","state":"blocked","mergeable":true,"mergedCommit":null,"reason":"merge: no check proved it: its tasks name none and the factory declares none; only the owner merges it. Read the change with \`git -C '/tmp/demo/other' diff 'main...churn/owner-unproved'\`, then run \`churn merge churn/owner-unproved\`","ownerAction":{"kind":"merge","protectedPaths":[]},"branch":"churn/owner-unproved","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[],"proofs":[]}]},
 {"order":"churn/owner-merging","slug":"owner-merging","title":"The owner's merge under way","state":"blocked","mergeable":false,"mergedCommit":null,"reason":"merge: changes protected paths AGENTS.md; only the owner merges it. Read the change with \`git -C '/tmp/demo/other' diff 'main...churn/owner-merging'\`, then run \`churn merge churn/owner-merging\`","ownerAction":{"kind":"merge","protectedPaths":["AGENTS.md"]},"branch":"churn/owner-merging","updatedAt":"$start","merge":{"askedAt":"$minute","doing":"checking","by":"owner"},
  "tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[],"proofs":[]}]},
 {"order":"churn/question","slug":"question","title":"A question for the owner","state":"blocked","mergeable":true,"mergedCommit":null,"reason":"Should the export include merged orders?","ownerAction":{"kind":"reply"},"branch":"churn/question","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[],"proofs":[]}]},
 {"order":"churn/merged-one","slug":"merged-one","title":"A merged order","state":"merged","mergeable":false,"mergedCommit":"4f1c2ab","reason":null,"branch":"churn/merged-one","updatedAt":"$start","merge":{"askedAt":"$minute","doing":"checking","by":"foreman"},
  "tasks":[{"n":1,"role":"implementer","state":"passed",
    "attempts":[{"attempt":"merged-one/implementer/1","terminal":"t7","result":"lost","outcome":null,"summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-12-22T09:00:00Z","endedAt":"2026-12-22T09:30:00Z","headCommit":null}],
    "proofs":[]}]},
 {"order":"churn/merged-unread","slug":"merged-unread","title":"Merged before a reply was read","state":"merged","mergeable":false,"mergedCommit":"7d2e9b4","reason":null,"branch":"churn/merged-unread","updatedAt":"$start","unreadReply":true,"tasks":[]},
 {"order":"churn/merged-two","slug":"merged-two","title":"Merged last week","state":"merged","mergeable":false,"mergedCommit":"9a0d3e1","reason":null,"branch":"churn/merged-two","updatedAt":"2026-12-18T15:00:00Z","unreadReply":true,"tasks":[]},
 {"order":"churn/merged-three","slug":"merged-three","title":"Also merged last week","state":"merged","mergeable":false,"mergedCommit":"c72b815","reason":null,"branch":"churn/merged-three","updatedAt":"2026-12-17T09:00:00Z","tasks":[]},
 {"order":"churn/cancelled-one","slug":"cancelled-one","title":"A cancelled order","state":"cancelled","mergeable":false,"mergedCommit":null,"reason":null,"branch":"churn/cancelled-one","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"failed",
    "attempts":[{"attempt":"cancelled-one/implementer/1","terminal":null,"result":"not_started","outcome":null,"summary":"wt: branch already exists","changedLines":null,"minutes":30,"startedAt":"2026-12-22T08:00:00Z","endedAt":null,"headCommit":null},
     {"attempt":"cancelled-one/implementer/2","terminal":"t18","result":"stopped","stoppedBy":"cancel","outcome":null,"summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-12-22T08:10:00Z","endedAt":"2026-12-22T08:20:00Z","headCommit":null}],
    "proofs":[]}]}]}$docs_orders
],"fullChecks":[
 {"repo":"/tmp/demo/churn","lastPass":{"commit":"4f1c2ab9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5","at":"$start"},"failingSince":null},
 {"repo":"/tmp/demo/other","lastPass":{"commit":"9a0d3e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d","at":"2026-12-18T15:00:00Z"},"failingSince":{"commit":"c72b815a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e","at":"$start"}}
]}
EOF
