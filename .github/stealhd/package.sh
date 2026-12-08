#!/usr/bin/env bash
# Reuse upstream's all-in-one pipeline, including the embedded Web and Hub.
set -euo pipefail
bun run download:tunwg
bun run build:web
(cd hub && bun run generate:embedded-web-assets)
out="$RUNNER_TEMP/packages"
mkdir -p "$out"
for target in bun-darwin-arm64 bun-linux-x64-baseline; do
    (cd cli && bun run scripts/build-executable.ts --with-web-assets --target "$target")
    dir="cli/dist-exe/$target"
    file "$dir/hapi"
    if [[ $target == bun-darwin-arm64 ]]; then
        file "$dir/hapi" | grep -E 'Mach-O.*arm64'
    else
        file "$dir/hapi" | grep -E 'ELF.*x86-64'
        HAPI_HOME="$RUNNER_TEMP/version-check" "$dir/hapi" --version | grep -F "${TAG#v}"
    fi
    tar -czf "$out/hapi-${target#bun-}.tar.gz" -C "$dir" hapi
done
cd "$out"
sha256sum *.tar.gz > SHA256SUMS
sha256sum -c SHA256SUMS
