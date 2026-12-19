#!/bin/bash
# Run from a fresh checkout with dependencies, web assets and x64 tunwg prepared.
set -euo pipefail
cd "$(dirname "$0")/.."
base="$PWD/windows-check"
tree="$base/build-src"
bin="$base/dist"
if [[ -e "$tree" || -e "$bin" ]]; then
    echo "Use a clean build directory; existing build outputs are not overwritten." >&2
    exit 1
fi
test "$(bun --version)" = 1.4.4
test -s hub/src/web/embeddedAssets.generated.ts
echo "abb6538ee38a23353fe5e5a4ba74a9d597ef1ebacdbf147df2e19325ccb8c7e8  shared/tools/tunwg/tunwg-x64-win32.exe" | shasum -a 256 -c -
mkdir -p "$tree/cli" "$bin"
cp -R cli/src cli/tsconfig.json cli/package.json "$tree/cli/"
cp tsconfig.base.json "$tree/"
ln -s ../../node_modules "$tree/node_modules"
ln -s ../../../cli/node_modules "$tree/cli/node_modules"
ln -s ../../../cli/tools "$tree/cli/tools"
ln -s ../../hub "$tree/hub"
ln -s ../../shared "$tree/shared"
if [[ ! -e "$base/node_modules" ]]; then ln -s ../hub/node_modules "$base/node_modules"; fi
git apply --check --directory=windows-check/build-src windows-check/acceptance-only.patch
git apply --directory=windows-check/build-src windows-check/acceptance-only.patch
git apply --check --directory=windows-check/build-src windows-check/launch-hooks.patch
git apply --directory=windows-check/build-src windows-check/launch-hooks.patch
bun test ./windows-check/win/binding.test.ts ./windows-check/win/relayCheck.test.ts
(
  cd "$tree/cli"
  bun build --compile --no-compile-autoload-dotenv --splitting --minify --bytecode \
    --format=esm --feature=HAPI_TARGET_WIN32_X64 --target=bun-windows-x64 \
    --outfile="$bin/Windows-Test-Engine.exe" "$base/win/Acceptance.ts"
)
pin=$(shasum -a 256 "$bin/Windows-Test-Engine.exe" | awk '{print $1}')
[[ "$pin" =~ ^[a-f0-9]{64}$ ]]
(
  cd "$base/rig"
  export CGO_ENABLED=0 GOOS=windows GOARCH=amd64
  go vet ./...
  go build -trimpath -buildvcs=false -ldflags="-s -w -X main.pinned=$pin" -o "$bin/Start.exe" .
)
