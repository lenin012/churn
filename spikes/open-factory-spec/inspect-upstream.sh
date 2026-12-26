#!/usr/bin/env bash
# Compares the public Open Factory Spec with the baseline our schemas were copied from.
# Usage: bash spikes/open-factory-spec/inspect-upstream.sh [tip-sha]
set -euo pipefail
export LC_ALL=C

url=https://github.com/warpdotdev/open-factory-spec
base=131a6e04ef01c287967a0470a55a9cf48b05b907
spec=(SPEC.md schemas)

root=$(cd "$(dirname "$0")/../.." && pwd)
local_dir=packages/definition/schemas

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# No credentials, no prompts, no user or system configuration.
unset GIT_DIR GIT_WORK_TREE GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT
export HOME="$tmp" XDG_CONFIG_HOME="$tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/usr/bin/false SSH_ASKPASS=/usr/bin/false

git -c credential.helper= clone -q "$url" "$tmp/repo" || { echo "public retrieval failed" >&2; exit 1; }
up() { git -C "$tmp/repo" "$@"; }

branch=$(up symbolic-ref --short refs/remotes/origin/HEAD)
branch=${branch#origin/}
tip=$(up rev-parse --verify "${1:-refs/remotes/origin/HEAD}^{commit}")
up cat-file -e "$base^{commit}"

echo "date (UTC): $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "source: $url"
echo "default branch: $branch (head $(up rev-parse refs/remotes/origin/HEAD))"
echo "baseline: $base"
echo "inspected tip: $tip"
revs=("$base")
[ "$tip" = "$base" ] || revs+=("$tip")
if up merge-base --is-ancestor "$base" "$tip"; then echo "baseline is an ancestor of tip: yes"; else echo "baseline is an ancestor of tip: NO"; fi

echo
echo "== releases and tags (live, not pinned by tip-sha)"
latest=$(curl -q -sS -o /dev/null -w '%{redirect_url}' -A inspect-upstream "$url/releases/latest") || latest=failed
case $latest in
  */releases/tag/*) release=${latest##*/releases/tag/}; echo "latest release: $release at $(up rev-parse "refs/tags/$release^{commit}")" ;;
  */releases) release=; echo "latest release: none ($url/releases/latest redirects to /releases)" ;;
  *) release=; echo "latest release: NOT VERIFIED ($latest)" ;;
esac
tags=$(up for-each-ref --sort=-creatordate --format='%(refname:short)' refs/tags)
if [ -n "$tags" ]; then
  newest=$(head -n 1 <<<"$tags")
  echo "newest tag: $newest at $(up rev-parse "$newest^{commit}")"
else
  echo "tags: none in a full clone"
fi

echo
echo "== declared versions (commit:file:line)"
for rev in "${revs[@]}"; do
  up grep -n -E '^# Open Factory Spec|MUST declare `schemaVersion|"const": "[0-9]+\.[0-9]+\.[0-9]+"' "$rev" -- SPEC.md 'schemas/*.json' | cut -c1-200
  up grep -n -E '"title": ".*\([0-9]+\.[0-9]+\.[0-9]+\)' "$rev" -- 'schemas/*.json'
done
echo "SPEC.md as the normative text:"
up grep -n 'Normative Specification' "$tip" -- README.md | cut -c1-200

echo
echo "== commits $base..$tip"
up log --format='%H %aI %s' "$base..$tip"
echo "count: $(up rev-list --count "$base..$tip")"

echo
echo "== changed files: spec text and schemas (${spec[*]})"
up diff --name-status "$base" "$tip" -- "${spec[@]}"
echo "== changed files: other"
up diff --name-status "$base" "$tip" -- . ':(exclude)SPEC.md' ':(exclude)schemas'
echo "== spec and schema diff"
up diff "$base" "$tip" -- "${spec[@]}"
echo "== end of diff"

echo
echo "== vendored files in $local_dir, byte for byte"
for file in "$root/$local_dir"/*; do
  name=${file##*/}
  case $name in
    LICENSE) path=LICENSE ;;
    *) path=schemas/$name ;;
  esac
  if up cat-file -e "$base:$path" 2>/dev/null; then
    if up show "$base:$path" | cmp -s - "$file"; then result=identical; else result=DIFFERENT; fi
    echo "$result: $name = $base:$path"
  else
    blob=$(git hash-object "$file")
    if up cat-file -e "$blob" 2>/dev/null; then found="content IS in the clone"; else found="content not in the clone"; fi
    echo "not upstream at baseline: $name ($found)"
  fi
done

echo
echo "== upstream schemas not copied"
for rev in "${revs[@]}"; do
  echo "schemas/ at $rev:"
  missing=0
  while read -r path; do
    echo "  $path"
    [ -f "$root/$local_dir/${path##*/}" ] || { echo "  NOT COPIED: $path"; missing=$((missing + 1)); }
  done < <(up ls-tree -r --name-only "$rev" -- schemas)
  echo "  not copied: $missing"
done

echo
echo "== local files that upstream might seem to own"
echo "$local_dir/SOURCE:"
sed 's/^/  /' "$root/$local_dir/SOURCE"
echo "paths named *user-config*, *hooks-json* or *x-sf* in any fetched ref's history:"
up log --all --format='%H' --name-only -- '*user-config*' '*hooks-json*' '*x-sf*'
echo "(end)"
for rev in "${revs[@]}"; do
  echo "mentions of user config, hooks.json or x-sf at $rev:"
  up grep -n -i -E 'user[ -]?config|hooks\.json|x-sf' "$rev" | cut -c1-600 || echo "  none"
done
echo "local origin:"
for name in user-config hooks-json x-sf; do
  path=$local_dir/$name.schema.json
  echo "  $path added by $(git -C "$root" log --diff-filter=A --format='%H %s' -- "$path")"
  grep -m 1 '"title"' "$root/$path" || echo "    (no title)"
done

echo
echo "== step 3: orchestration terms in the spec and schemas at $tip"
up grep -n -i -w -E 'join|parallel|queue|serial|fifo|retry|retries|loop|approval|approve|attempts?|merge|branch' "$tip" -- "${spec[@]}" | cut -c1-200

echo
echo "== result"
if [ "$tip" = "$base" ]; then echo "upstream moved since baseline: NO"; else echo "upstream moved since baseline: YES"; fi
if up diff --quiet "$base" "$tip" -- "${spec[@]}"; then echo "spec or schemas changed: NO"; else echo "spec or schemas changed: YES"; fi
[ "$tip" != "$base" ] || echo "Neither upstream nor the spec and schemas changed."
if [ -n "${release:-}" ]; then
  echo "latest release $release differs from tip: $([ "$(up rev-parse "refs/tags/$release^{commit}")" = "$tip" ] && echo no || echo yes)"
else
  echo "no tagged release found to distinguish from the tip"
fi
