orca := env_var_or_default("ORCA_CLI", "orca")

default: check

setup:
    bun install --frozen-lockfile
    {{ quote(orca) }} plugin types . --json

lint:
    bun run oxlint --deny typescript/no-explicit-any src
    bash -n scripts/agent-account.sh
    bash -n scripts/claude-account-launch.sh
    bash -n scripts/codex-account-launch.sh
    bash -n scripts/tests/agent-account.test.sh
    bash -n scripts/tests/claude-account-launch.test.sh
    bash -n scripts/tests/codex-account-launch.test.sh

typecheck:
    bun run tsc --noEmit

test:
    {{ quote(orca) }} plugin test . --json
    bash scripts/tests/agent-account.test.sh
    bash scripts/tests/claude-account-launch.test.sh
    bash scripts/tests/codex-account-launch.test.sh

validate:
    #!/usr/bin/env bash
    set -euo pipefail
    package=$(mktemp -d)
    trap 'rm -rf "$package"' EXIT
    git ls-files --cached --others --exclude-standard --deduplicate -z |
      while IFS= read -r -d '' path; do
        if [[ -f "$path" || -L "$path" ]]; then
          printf '%s\0' "$path"
        fi
      done | tar -cf - --null -T - | tar -xf - -C "$package"
    {{ quote(orca) }} plugin validate "$package" --json

check: lint typecheck test validate
