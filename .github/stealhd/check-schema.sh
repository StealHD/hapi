#!/usr/bin/env bash
# Run in an unprivileged, dependency-installed checkout before packaging or promotion.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ -z "${SCHEMA_BASE_SHA:-}" ]] && git rev-parse --verify -q HEAD^ >/dev/null; then
    # A client release compares with the last released ancestor, not its own tag.
    prior=$(git describe --tags --match 'client-v[0-9]*' --abbrev=0 HEAD^ 2>/dev/null || true)
    if [[ -n "$prior" ]]; then
        SCHEMA_BASE_SHA=$(git rev-parse "$prior^{commit}")
        export SCHEMA_BASE_SHA
    fi
fi
bun hub/scripts/check-schema.ts
bun run --cwd hub test ./scripts/check-schema.test.ts ./src/store/senmora/ \
    ./src/store/schemaLineage.test.ts ./src/store/migration-steps.test.ts \
    ./src/web/routes/mfa.test.ts
