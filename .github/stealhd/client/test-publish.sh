#!/usr/bin/env bash
# No token or network. Exercise the same publish script with a fake gh executable.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export RUNNER_TEMP="$work" GITHUB_STEP_SUMMARY="$work/summary"
export GITHUB_REPOSITORY=StealHD/hapi GITHUB_REF_NAME=client-v1.0.10 GITHUB_REF=refs/tags/client-v1.0.10
GITHUB_SHA=$(git rev-parse HEAD)
export GITHUB_SHA
mkdir "$work/packages"
(
    cd "$work/packages"
    files=(HAPI-Mac-Apple-Silicon.zip HAPI-Linux-x86_64.zip HAPI-Windows-x64.zip)
    for f in "${files[@]}"; do echo "$f" > "$f"; done
    sha256sum "${files[@]}" > SHA256SUMS
)
cat > "$work/gh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
    api*commits/*) echo "$GITHUB_SHA" ;;
    api*'.draft == false'*) echo "${PREVIOUS_TAG:-client-v1.0.9}" ;;
    api*'.draft == true'*)
        sha256sum ./*.zip ./SHA256SUMS | awk '{sub(/^\.\//,"",$2); print "sha256:" $1 "\t" $2}'
        if [[ ${BAD_REMOTE:-} == 1 ]]; then echo unexpected; fi ;;
    'release create '*)
        [[ " $* " == *' --draft '* && " $* " == *' --verify-tag '* ]]
        touch "$RUNNER_TEMP/draft" ;;
    'release edit '*)
        [[ -e $RUNNER_TEMP/draft && " $* " == *' --draft=false --latest '* ]]
        touch "$RUNNER_TEMP/published" ;;
    *) exit 2 ;;
esac
SH
chmod +x "$work/gh"
export PATH="$work:$PATH"
publish=.github/stealhd/client/publish.sh
bash "$publish"
[[ -f $work/published ]]
rm "$work/published" "$work/draft"
if PREVIOUS_TAG=client-v1.0.11 bash "$publish" >/dev/null; then exit 1; fi
[[ ! -e $work/draft ]]
if BAD_REMOTE=1 bash "$publish" >/dev/null; then exit 1; fi
[[ -e $work/draft && ! -e $work/published ]]
rm "$work/draft"
echo damaged >> "$work/packages/HAPI-Windows-x64.zip"
if bash "$publish" >/dev/null; then exit 1; fi
[[ ! -e $work/draft ]]
echo 'Client release guards passed.'
