#!/bin/sh
# Stand-in for sf: a fixed roster with every state the mods show, a request in every state, and the
# commands the dialogs run, `curate` among them.
# The mods run it when SF_COMMAND holds its absolute path. Each call is added to the log below.
# An order, reply, request or answer whose text says "fail" fails, as does a merge of an id that says it.
dir="$(cd "$(dirname "$0")" && pwd)"
log="${TMPDIR:-/tmp}/sf-stand-in.log"
{ printf 'sf'; printf " '%s'" "$@"; echo; } >>"$log"
case "$1" in
  factories)
    echo '{"factories":[{"repo":"/tmp/demo/software-factories","name":"software-factories"},{"repo":"/tmp/demo/other","name":"other"}]}'
    exit ;;
  order | say)
    for file; do :; done
    sed 's/^/    | /' "$file" >>"$log"
    echo >>"$log"
    if grep -q fail "$file"; then echo "stand-in: $1 failed, as the text asked" >&2; exit 1; fi
    if [ "$1" = order ]; then echo '{"order":"sf/demo","slug":"demo","event":"input:00000000-0000-0000-0000-000000000000"}'; fi
    exit ;;
  merge)
    case "$2" in *fail*) echo "stand-in: merge refused, as the id asked" >&2; exit 1 ;; esac
    printf '{"order":"%s","slug":"%s"}\n' "$2" "${2#sf/}"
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
      list)
        cat <<'EOF'
{"requests":[
{"request":"00000000-0000-0000-0000-000000000005","repo":"/tmp/demo/software-factories","name":"software-factories","text":"Show how long each attempt took.","state":"running","reason":null,"createdAt":"2026-01-05T12:00:00.000Z","updatedAt":"2026-01-05T12:00:00.000Z","entries":[]},
{"request":"00000000-0000-0000-0000-000000000004","repo":"/tmp/demo/other","name":"other","text":"Add a way to export the roster.\nI want to open it in a spreadsheet.\nKeep it small.","state":"asked","reason":null,"createdAt":"2026-01-04T12:00:00.000Z","updatedAt":"2026-01-04T12:05:00.000Z","entries":[
 {"kind":"questions","questions":[
  {"field":"public_name","question":"What should the command be called?","options":["sf export","sf roster --csv","A flag on the command that already prints the roster, so that there is no new command to learn or to document"],"default":"sf export","blocks":true},
  {"field":"behavior","question":"Should merged orders be included?","options":["Yes","No"],"default":"No","blocks":false}
 ],"at":"2026-01-04T12:05:00.000Z"}
]},
{"request":"00000000-0000-0000-0000-000000000003","repo":"/tmp/demo/software-factories","name":"software-factories","text":"Limit how many times a check is retried.","state":"drafted","reason":null,"createdAt":"2026-01-03T12:00:00.000Z","updatedAt":"2026-01-03T12:10:00.000Z","entries":[
 {"kind":"order","order":{"title":"Limit check retries"},"at":"2026-01-03T12:10:00.000Z"}
]},
{"request":"00000000-0000-0000-0000-000000000002","repo":"/tmp/demo/other","name":"other","text":"Make it faster.","state":"failed","reason":"the curator ended without a draft or a question","createdAt":"2026-01-02T12:00:00.000Z","updatedAt":"2026-01-02T12:03:00.000Z","entries":[]},
{"request":"00000000-0000-0000-0000-000000000001","repo":"/tmp/demo/software-factories","name":"software-factories","text":"Fix the typo in the README.","state":"handed_in","reason":null,"createdAt":"2026-01-01T12:00:00.000Z","updatedAt":"2026-01-01T12:20:00.000Z","entries":[
 {"kind":"order","order":{"title":"Fix the README typo"},"at":"2026-01-01T12:08:00.000Z"}
]}
]}
EOF
        exit ;;
      *)
        echo "stand-in: unknown command: curate $2" >&2
        exit 1 ;;
    esac ;;
esac
start="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
# The start of this minute, so that the count of seconds moves between reads.
minute="$(date -u +%Y-%m-%dT%H:%M:00Z)"
cat <<EOF
{"repos":[
{"repo":"/tmp/demo/software-factories","name":"software-factories","running":2,"orders":[
 {"order":"sf/just-in","slug":"just-in","title":"Just handed in","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"branch":"sf/just-in","updatedAt":"$minute","tasks":[]},
 {"order":"sf/waiting","slug":"waiting","title":"Waits for two others","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"branch":"sf/waiting","updatedAt":"$start","tasks":[],
  "waitsFor":[{"order":"sf/outcome-line","slug":"outcome-line","title":"Accept an outcome line in bold","state":"open"},
   {"order":"sf/slow-checks","slug":"slow-checks","title":"Stop a check at its limit","state":"blocked"}]},
 {"order":"sf/checking","slug":"checking","title":"Checks under way","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"branch":"sf/checking","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"running",
    "attempts":[{"attempt":"checking/implementer/1","terminal":"t8","result":"reported","outcome":"done","summary":"Added the limit.","changedLines":9,"minutes":30,"startedAt":"$start","endedAt":"$start","headCommit":"b31d0aa"}],
    "proofs":[]}]},
 {"order":"sf/outcome-line","slug":"outcome-line","title":"Accept an outcome line in bold","state":"open","mergeable":false,"mergedCommit":null,"reason":null,"branch":"sf/outcome-line","updatedAt":"$start",
  "tasks":[
   {"n":1,"role":"implementer","state":"passed",
    "attempts":[
     {"attempt":"outcome-line/implementer/1","terminal":"t1","result":"no_report","outcome":null,"summary":null,"changedLines":0,"minutes":30,"startedAt":"2026-12-24T10:00:00Z","endedAt":"2026-12-24T10:12:00Z","headCommit":null},
     {"attempt":"outcome-line/implementer/2","terminal":"t2","result":"reported","outcome":"done","summary":"Accepted bold and code outcome lines.\nAdded two tests.","changedLines":14,"minutes":30,"startedAt":"2026-12-24T11:00:00Z","endedAt":"2026-12-24T11:09:00Z","headCommit":"e74475a"}],
    "proofs":[{"name":"typecheck","passed":true,"timedOut":false,"commit":"e74475a","ranAt":"2026-12-24T11:10:00Z","logPath":"$dir/failed-check.txt"}]},
   {"n":2,"role":"reviewer","state":"running",
    "attempts":[{"attempt":"outcome-line/reviewer/1","terminal":"t3","result":"running","outcome":null,"summary":null,"changedLines":null,"minutes":30,"startedAt":"$start","endedAt":null,"headCommit":null}],
    "proofs":[]},
   {"n":3,"role":"verifier","state":"waiting","attempts":[],"proofs":[]}]},
 {"order":"sf/slow-checks","slug":"slow-checks","title":"Stop a check at its limit","state":"blocked","mergeable":false,"mergedCommit":null,"reason":"the tests fail twice in a row","branch":"sf/slow-checks","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"failed",
    "attempts":[
     {"attempt":"slow-checks/implementer/1","terminal":"t4","result":"over_minutes","outcome":null,"summary":null,"changedLines":3,"minutes":1,"startedAt":"2026-12-23T09:00:00Z","endedAt":"2026-12-23T09:01:00Z","headCommit":null},
     {"attempt":"slow-checks/implementer/2","terminal":"t5","result":"over_diff","outcome":null,"summary":null,"changedLines":900,"minutes":30,"startedAt":"2026-12-23T10:00:00Z","endedAt":"2026-12-23T10:20:00Z","headCommit":null},
     {"attempt":"slow-checks/implementer/3","terminal":"t6","result":"reported","outcome":"done","summary":"Done, but a test still fails.","changedLines":22,"minutes":30,"startedAt":"2026-12-23T11:00:00Z","endedAt":"2026-12-23T11:15:00Z","headCommit":"98ad7cc"}],
    "proofs":[
     {"name":"typecheck","passed":true,"timedOut":false,"commit":"98ad7cc","ranAt":"2026-12-23T11:16:00Z","logPath":"$dir/failed-check.txt"},
     {"name":"test","passed":false,"timedOut":false,"commit":"98ad7cc","ranAt":"2026-12-23T11:17:00Z","logPath":"$dir/failed-check.txt"},
     {"name":"slow","passed":false,"timedOut":true,"commit":"98ad7cc","ranAt":"2026-12-23T11:18:00Z","logPath":"$dir/no-such.log"}]}]}]},
{"repo":"/tmp/demo/other","name":"other","running":0,"orders":[
 {"order":"sf/ready-one","slug":"ready-one","title":"An order ready to merge","state":"open","mergeable":true,"mergedCommit":null,"reason":null,"branch":"sf/ready-one","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[],"proofs":[]}]},
 {"order":"sf/merged-one","slug":"merged-one","title":"A merged order","state":"merged","mergeable":false,"mergedCommit":"4f1c2ab","reason":null,"branch":"sf/merged-one","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"passed",
    "attempts":[{"attempt":"merged-one/implementer/1","terminal":"t7","result":"lost","outcome":null,"summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-12-22T09:00:00Z","endedAt":"2026-12-22T09:30:00Z","headCommit":null}],
    "proofs":[]}]},
 {"order":"sf/merged-two","slug":"merged-two","title":"Merged last week","state":"merged","mergeable":false,"mergedCommit":"9a0d3e1","reason":null,"branch":"sf/merged-two","updatedAt":"2026-12-18T15:00:00Z","tasks":[]},
 {"order":"sf/merged-three","slug":"merged-three","title":"Also merged last week","state":"merged","mergeable":false,"mergedCommit":"c72b815","reason":null,"branch":"sf/merged-three","updatedAt":"2026-12-17T09:00:00Z","tasks":[]},
 {"order":"sf/cancelled-one","slug":"cancelled-one","title":"A cancelled order","state":"cancelled","mergeable":false,"mergedCommit":null,"reason":null,"branch":"sf/cancelled-one","updatedAt":"$start",
  "tasks":[{"n":1,"role":"implementer","state":"failed",
    "attempts":[{"attempt":"cancelled-one/implementer/1","terminal":null,"result":"not_started","outcome":null,"summary":"wt: branch already exists","changedLines":null,"minutes":30,"startedAt":"2026-12-22T08:00:00Z","endedAt":null,"headCommit":null}],
    "proofs":[]}]}]}
]}
EOF
