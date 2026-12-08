#!/usr/bin/env bash
# Execute only the trusted script from the original custom commit in this job.
set -euo pipefail
[[ $GITHUB_REPOSITORY == StealHD/hapi && $GITHUB_REF == refs/heads/custom ]]
[[ $EXPECTED =~ ^[a-f0-9]{40}$ && $TAG =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]]
out="$RUNNER_TEMP/packages"
assets=(hapi-darwin-arm64.tar.gz hapi-linux-x64-baseline.tar.gz)
(
    cd "$out"
    sha256sum "${assets[@]}" | cmp - SHA256SUMS
)
if [[ $MERGED == true ]]; then
    git fetch --no-tags "$RUNNER_TEMP/source/candidate.bundle" refs/heads/stealhd-candidate
    [[ $(git rev-parse FETCH_HEAD) == "$EXPECTED" ]]
    [[ $(git rev-parse "$EXPECTED^1") == "$GITHUB_SHA" ]]
    git diff --quiet "$GITHUB_SHA" "$EXPECTED" -- .github/workflows .github/stealhd
else
    [[ $EXPECTED == "$GITHUB_SHA" ]]
fi

remote=$(git ls-remote --exit-code origin refs/heads/custom | cut -f1)
if [[ $remote == "$EXPECTED" ]]; then
    echo 'custom already matches the verified source.'
elif [[ $remote == "$GITHUB_SHA" && $MERGED == true ]]; then
    git push origin "$EXPECTED:refs/heads/custom"
else
    echo '::error::custom moved during verification. Run the workflow again on the latest commit.'
    exit 1
fi

release="custom-$TAG-${EXPECTED:0:12}"
existing=$(gh api "repos/$GITHUB_REPOSITORY/releases?per_page=100" --paginate \
    | jq -r --arg tag "$release" '.[] | select(.tag_name == $tag) | [(.assets | length), .html_url] | @tsv')
if [[ -n $existing ]]; then
    [[ ${existing%%$'\t'*} == 3 ]] || { echo '::error::Incomplete release. Inspect the existing draft.'; exit 1; }
    url=${existing#*$'\t'}
else
    url=$(gh release create "$release" --repo "$GITHUB_REPOSITORY" --target "$EXPECTED" \
        --draft --title "HAPI $TAG · custom ${EXPECTED:0:12}" \
        --notes "Upstream: https://github.com/tiann/hapi/releases/tag/$TAG
Source: https://github.com/$GITHUB_REPOSITORY/commit/$EXPECTED
Checks: $GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID

Standalone macOS arm64 and Linux x86-64 (baseline) builds. Verify SHA256SUMS before installation." \
        "$out/${assets[0]}" "$out/${assets[1]}" "$out/SHA256SUMS")
fi
echo "Verified build for $EXPECTED · [Release]($url)" >> "$GITHUB_STEP_SUMMARY"
