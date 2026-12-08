#!/usr/bin/env bash
set -euo pipefail

[[ $GITHUB_REPOSITORY == StealHD/hapi && $GITHUB_REF == "refs/tags/$GITHUB_REF_NAME" ]]
tag=$GITHUB_REF_NAME
[[ $tag =~ ^client-v(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$ ]]
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]]
[[ $(gh api "repos/$GITHUB_REPOSITORY/commits/$tag" --jq .sha) == "$GITHUB_SHA" ]]

cd "$RUNNER_TEMP/packages"
files=(HAPI-Mac-Apple-Silicon.zip HAPI-Linux-x86_64.zip HAPI-Windows-x64.zip)
sha256sum "${files[@]}" | cmp - SHA256SUMS

# Never overwrite a published tag or move the stable channel backwards on an old re-run.
tags=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" \
    --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name')
last=$(printf '%s\n' "$tags" | sed -nE '/^client-v[0-9]+\.[0-9]+\.[0-9]+$/p' | sort -V | tail -1)
if [[ -n $last && ( $last == "$tag" || $(printf '%s\n' "$last" "$tag" | sort -V | tail -1) != "$tag" ) ]]; then
    echo "::error::A client version at or above $tag is already published"
    exit 1
fi

gh release create "$tag" --repo "$GITHUB_REPOSITORY" --verify-tag --target "$GITHUB_SHA" --draft \
    --title "HAPI Senmora ${tag#client-v}" \
    --notes "Windows x64 · Apple Silicon Mac · Linux x86-64
校验 SHA256SUMS 后解压，阅读 README.txt。可将 PROMPT.txt 交给本机 Codex。个人 Key 仅在本机交互终端输入。
已有新版启动器可执行 hapi-senmora update。
https://github.com/$GITHUB_REPOSITORY/commit/$GITHUB_SHA" \
    "${files[@]}" SHA256SUMS

# GitHub's asset digest is also the updater's trust anchor. Publish only once all four match.
remote=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" \
    --jq ".[] | select(.draft == true and .tag_name == \"$tag\") | .assets[] | select(.state == \"uploaded\") | [.digest, .name] | @tsv")
diff -u <(sha256sum "${files[@]}" SHA256SUMS | awk '{print "sha256:" $1 "\t" $2}' | sort) \
    <(printf '%s\n' "$remote" | sort)
gh release edit "$tag" --repo "$GITHUB_REPOSITORY" --draft=false --latest
echo "Published [$tag](https://github.com/$GITHUB_REPOSITORY/releases/tag/$tag) from $GITHUB_SHA" >> "$GITHUB_STEP_SUMMARY"
