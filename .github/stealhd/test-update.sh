#!/usr/bin/env bash
set -euo pipefail
# Offline rehearsal with a private git config, dummy gh and file-only remotes.
root=$(mktemp -d "${TMPDIR:-/tmp}/hapi-test.XXXXXXXX")
trap 'rm -rf -- "$root"' EXIT
export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_GLOBAL="$root/gitconfig"
unset GH_TOKEN GITHUB_TOKEN GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export HOME="$root/home" GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
export RUNNER_TEMP="$root/runner" GITHUB_OUTPUT="$root/job" GITHUB_STEP_SUMMARY="$root/summary" GITHUB_EVENT_NAME=schedule
export GITHUB_REPOSITORY=StealHD/hapi GITHUB_REF=refs/heads/custom GITHUB_SERVER_URL=https://github.com GITHUB_RUN_ID=123
fork=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$HOME" "$RUNNER_TEMP" "$root/bin"
cat > "$root/bin/gh" <<'GH'
#!/usr/bin/env bash
set -eu
case "$*" in
  'api repos/tiann/hapi/releases/latest'*) echo v1.1.0 ;;
  'api repos/StealHD/hapi/releases?per_page=100 --paginate') echo '[]' ;;
  'release create custom-v1.1.0-'*) [[ "$*" == *--draft* ]] && echo 'https://example.invalid/draft' ;;
  *) echo "unexpected gh $*" >&2; exit 77 ;;
esac
GH
chmod +x "$root/bin/gh"
export PATH="$root/bin:$PATH"
cd "$root"
git config --global user.name simulation
git config --global user.email simulation@example.invalid
git config --global url."file://$root/source".insteadOf https://github.com/tiann/hapi.git
git init -q -b main source
cd source
mkdir -p cli .github/workflows
echo '{"packageManager":"bun@1.4.4"}' > package.json
echo '{"version":"1.0.0"}' > cli/package.json
echo original > .github/workflows/publish.yml
echo original > hello.txt
git add . && git commit -qm 'v1.0.0'
git tag v1.0.0
git switch -qc custom
git rm -q .github/workflows/publish.yml
mkdir -p .github/workflows .github/stealhd
cp "$fork"/{prepare,promote}.sh .github/stealhd/
echo custom > .github/workflows/stealhd.yml
echo personal > my.patch
git add . && git commit -qm personal
git switch -q main
echo new > .github/workflows/publish.yml
echo new > .github/workflows/upstream-only.yml
echo upstream > hello.txt
echo '{"version":"1.1.0"}' > cli/package.json
git add . && git commit -qm upgrade
git tag v1.1.0
cd "$root"
git clone -q --bare source remote.git
git clone -q --no-tags -b custom remote.git candidate
git clone -q --no-tags -b custom remote.git privileged
git clone -q --no-tags -b custom remote.git conflict
cd candidate
export GITHUB_SHA
GITHUB_SHA=$(git rev-parse HEAD)
bash .github/stealhd/prepare.sh > "$root/upgrade.log" 2>&1 || { cat "$root/upgrade.log"; exit 1; }
grep -qx 'tag=v1.1.0' "$GITHUB_OUTPUT"
grep -qx "upstream=$(git rev-parse HEAD^2)" "$GITHUB_OUTPUT"
grep -qx 'merged=true' "$GITHUB_OUTPUT"
grep -qx 'build=true' "$GITHUB_OUTPUT"
grep -qx 'bun=1.4.4' "$GITHUB_OUTPUT"
export EXPECTED MERGED=true TAG=v1.1.0
EXPECTED=$(git rev-parse HEAD)
[[ $(git ls-files .github/workflows) == .github/workflows/stealhd.yml && $(cat my.patch) == personal && $(cat hello.txt) == upstream ]]
git bundle verify "$RUNNER_TEMP/candidate.bundle"
echo 'PASS merge of release preserves patch and ignores upstream release workflows'
cd "$root/privileged"
mkdir -p "$RUNNER_TEMP/source" "$RUNNER_TEMP/packages"
mv "$RUNNER_TEMP/candidate.bundle" "$RUNNER_TEMP/source/"
(cd "$RUNNER_TEMP/packages"; echo mac > hapi-darwin-arm64.tar.gz; echo linux > hapi-linux-x64-baseline.tar.gz; sha256sum -- *.tar.gz > SHA256SUMS)
echo broken >> "$RUNNER_TEMP/packages/hapi-darwin-arm64.tar.gz"
if bash .github/stealhd/promote.sh > "$root/reject" 2>&1; then exit 11; fi
[[ $(git ls-remote origin refs/heads/custom | cut -f1) == "$GITHUB_SHA" ]]
echo 'PASS invalid checksums reject promotion'
echo mac > "$RUNNER_TEMP/packages/hapi-darwin-arm64.tar.gz"
bash .github/stealhd/promote.sh
[[ $(git ls-remote origin refs/heads/custom | cut -f1) == "$EXPECTED" ]]
grep -q 'example.invalid/draft' "$GITHUB_STEP_SUMMARY"
echo 'PASS clean bundle promotes exact candidate and invokes only fake draft release'
git checkout --detach -q "$EXPECTED"
export GITHUB_SHA="$EXPECTED"
: > "$GITHUB_OUTPUT"
bash .github/stealhd/prepare.sh
grep -qx 'build=false' "$GITHUB_OUTPUT"
: > "$GITHUB_OUTPUT"
GITHUB_EVENT_NAME=workflow_dispatch bash .github/stealhd/prepare.sh
grep -qx 'build=true' "$GITHUB_OUTPUT"
grep -qx 'merged=false' "$GITHUB_OUTPUT"
echo 'PASS unchanged schedule skips builds and manual rebuild is allowed'
cd "$root/conflict"
echo personal > hello.txt
git commit -qam 'overlapping edit'
GITHUB_SHA=$(git rev-parse HEAD)
if bash .github/stealhd/prepare.sh > "$root/conflict.log" 2>&1; then exit 9; fi
grep -q hello.txt "$RUNNER_TEMP/codex-handoff.md"
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" && $(git ls-remote origin refs/heads/custom | cut -f1) == "$EXPECTED" ]]
echo 'PASS real content conflict leaves remote unchanged and reports exact file'
git merge --abort
export MERGED=false EXPECTED="$GITHUB_SHA"
if bash .github/stealhd/promote.sh > "$root/stale" 2>&1; then exit 10; fi
grep -q 'custom moved' "$root/stale"
echo 'PASS stale candidate cannot overwrite a newer remote'
