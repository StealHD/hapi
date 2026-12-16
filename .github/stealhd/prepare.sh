#!/usr/bin/env bash
# Construct a local candidate. Only the promotion job can update custom.
set -euo pipefail
base=$(git rev-parse HEAD)
[[ $base == "$GITHUB_SHA" ]]
merged=false
upstream=
build=true
version() { jq -er '.version | select(test("^[0-9]+\\.[0-9]+\\.[0-9]+$"))' cli/package.json; }
tag="v$(version)"

if [[ $GITHUB_EVENT_NAME == schedule || $GITHUB_EVENT_NAME == workflow_dispatch ]]; then
    tag=$(gh api repos/tiann/hapi/releases/latest --jq 'select(.draft == false and .prerelease == false) | .tag_name')
    [[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "::error::Invalid upstream release tag"; exit 1; }
    git fetch --no-tags https://github.com/tiann/hapi.git "refs/tags/$tag"
    upstream=$(git rev-parse 'FETCH_HEAD^{commit}')
    echo "Upstream stable release: $tag ($upstream)" >> "$GITHUB_STEP_SUMMARY"
    if git merge-base --is-ancestor "$upstream" "$base"; then
        if [[ $GITHUB_EVENT_NAME == schedule ]]; then build=false; fi
    else
        git config user.name 'github-actions[bot]'
        git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
        # The default branch owns its workflow set. A workflow-only upstream
        # conflict must not pull in npm, app-store or upstream review automation.
        result=0
        git -c merge.renames=false merge --no-ff --no-commit "$upstream" || result=$?
        if [[ $result != 0 ]] && ! git ls-files -u | grep . >/dev/null; then
            echo "::error::Merge failed before producing a conflict list"
            exit 1
        fi
        [[ $(git rev-parse MERGE_HEAD) == "$upstream" ]]
        # Resolve modify/delete entries before restoring the fork's workflow set.
        # This is a disposable candidate checkout, never the deployed branch.
        git rm -qrf --ignore-unmatch -- .github/workflows
        git restore --source=HEAD --staged --worktree -- .github/workflows
        if [[ -n $(git ls-files -u) ]]; then
            {
                echo "# StealHD/hapi · $tag 合并冲突"
                echo
                echo "custom 基线 $base"
                echo "tiann/hapi 稳定版 $tag 对应 $upstream"
                echo
                echo "请让 Codex 在独立分支合并上述稳定版，保留本仓库的 .github/workflows，逐项处理以下冲突。"
                echo "运行测试后向 StealHD/hapi 的 custom 分支提交草稿 PR，不向上游提交。"
                echo
                git -c core.quotePath=true diff --name-only --diff-filter=U | sed 's/^/    /'
            } > "$RUNNER_TEMP/codex-handoff.md"
            cat "$RUNNER_TEMP/codex-handoff.md" >> "$GITHUB_STEP_SUMMARY"
            echo "::error::Merge conflict. custom is unchanged. See the Codex handoff in the run summary."
            exit 1
        fi
        git diff --cached --quiet HEAD -- .github/workflows
        git commit -m "Merge tiann/hapi $tag into custom"
        merged=true
        git branch stealhd-candidate HEAD
        git bundle create "$RUNNER_TEMP/candidate.bundle" refs/heads/stealhd-candidate "^$base"
    fi
fi

[[ v$(version) == "$tag" ]] || { echo "::error::CLI version does not match the stable release"; exit 1; }
sha=$(git rev-parse HEAD)
bun_version=$(jq -er '.packageManager | select(test("^bun@[0-9]+\\.[0-9]+\\.[0-9]+$")) | sub("^bun@"; "")' package.json)
printf 'upstream=%s\n' "$upstream" >> "$GITHUB_OUTPUT"
printf 'build=%s\nmerged=%s\nsha=%s\ntag=%s\nbun=%s\n' "$build" "$merged" "$sha" "$tag" "$bun_version" >> "$GITHUB_OUTPUT"
printf '\nCandidate: %s · build: %s · merge: %s\n' "$sha" "$build" "$merged" >> "$GITHUB_STEP_SUMMARY"
