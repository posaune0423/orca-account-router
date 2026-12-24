#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="${ROOT}/scripts/codex-account-launch.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
export HOME="${TMP}/home"
export XDG_CONFIG_HOME="${HOME}/.config"
export XDG_STATE_HOME="${HOME}/.local/state"
export CODEX_TEST_CAPTURE="${TMP}/capture"
unset AGENT_ACCOUNTS_FILE GHQ_ROOT CODEX_HOME ORCA_CODEX_HOME
config="${XDG_CONFIG_HOME}/agent-accounts/config"
primary="${HOME}/primary account/home"
backup="${HOME}/backup account/home"
outside="${HOME}/outside account/home"
project="${TMP}/project"
bin="${TMP}/fake bin"
shadow="${TMP}/shadow"
mkdir -p "${config%/*}" "${primary}" "${backup}" "${outside}" "${project}" "${bin}" "${shadow}"
for tool in bash git tr cat mkdir readlink; do
	ln -s "$(command -v "${tool}")" "${bin}/${tool}"
done
cat >"${bin}/codex" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "${CODEX_HOME-<unset>}" "${ORCA_CODEX_HOME-<unset>}" "$#" "$@" >"${CODEX_TEST_CAPTURE}"
cat
EOF
chmod +x "${bin}/codex"
ln -s "${SCRIPT}" "${shadow}/codex"

cat >"${config}" <<EOF
path other ${TMP}/elsewhere
route * personal
dir personal codex ${primary}
dir personal codex-failover ${backup}
dir other codex ${outside}
dir other codex-failover ${outside}
EOF

pass=0
fail=0
assert_eq() {
	if [[ "$1" == "$2" ]]; then
		pass=$((pass + 1))
	else
		printf 'FAIL: %s (expected %q, got %q)\n' "$3" "$2" "$1" >&2
		fail=$((fail + 1))
	fi
}

launch() (
	cd "${project}"
	export PATH="${shadow}:${bin}"
	exec "$@"
)

reject() {
	local reason="$1" status=0
	shift
	rm -f -- "${CODEX_TEST_CAPTURE}"
	launch "$@" </dev/null >"${TMP}/stdout" 2>"${TMP}/stderr" || status=$?
	assert_eq "${status}" 1 'refusal exits with an error'
	assert_eq "$([[ ! -e "${CODEX_TEST_CAPTURE}" ]] && printf absent)" absent 'refusal does not run Codex'
	assert_eq "$(cat "${TMP}/stdout")" '' 'refusal stays off the app-server protocol stream'
	assert_eq "$(cat "${TMP}/stderr")" "codex-account-launch: ${reason}" 'refusal omits paths and arguments'
}

CODEX_HOME="${outside}" launch codex --model 'two words' '' </dev/null
assert_eq "$(cat "${CODEX_TEST_CAPTURE}"; printf .)" "$(printf '%s\n' "${primary}" '<unset>' 3 --model 'two words' ''; printf .)" 'standalone launch uses primary and preserves arguments'

CODEX_HOME="${primary}" ORCA_CODEX_HOME="${primary}" launch "${SCRIPT}" --orca --model fixture </dev/null
assert_eq "$(cat "${CODEX_TEST_CAPTURE}")" "$(printf '%s\n' "${primary}" "${primary}" 2 --model fixture)" 'Orca terminal launch keeps the routed primary'

CODEX_HOME="${backup}" launch "${SCRIPT}" --orca app-server <<<'{"id":1}' >"${TMP}/stdout"
assert_eq "$(cat "${CODEX_TEST_CAPTURE}")" "$(printf '%s\n' "${backup}" '<unset>' 1 app-server)" 'new native chat keeps an allowed Orca account without a terminal marker'
assert_eq "$(cat "${TMP}/stdout")" '{"id":1}' 'app-server receives stdin and owns stdout'

CODEX_HOME="${backup}" ORCA_CODEX_HOME="${primary}" launch "${SCRIPT}" --orca resume fixture-session </dev/null
assert_eq "$(cat "${CODEX_TEST_CAPTURE}")" "$(printf '%s\n' "${backup}" "${backup}" 2 resume fixture-session)" 'terminal resume preserves the pinned account and session ID despite a stale marker'

rm -f -- "${CODEX_TEST_CAPTURE}"
CODEX_HOME="${backup}" ORCA_CODEX_HOME="${backup}" launch "${SCRIPT}" --check-orca </dev/null
assert_eq "$([[ ! -e "${CODEX_TEST_CAPTURE}" ]] && printf absent)" absent 'terminal hook guard validates without starting Codex'

outside_reason='Orca selected a Codex account outside this route'
CODEX_HOME="${outside}" reject "${outside_reason}" "${SCRIPT}" --orca app-server
CODEX_HOME="${outside}" ORCA_CODEX_HOME="${backup}" reject "${outside_reason}" "${SCRIPT}" --check-orca
CODEX_HOME='' reject "${outside_reason}" "${SCRIPT}" --orca app-server

rm -r -- "${backup}"
CODEX_HOME="${backup}" reject 'the selected Codex directory is unavailable' "${SCRIPT}" --orca resume fixture-session

route_error='cannot verify the Codex route for this Orca launch'
rm -- "${config}"
CODEX_HOME="${outside}" reject "${route_error}" "${SCRIPT}" --orca app-server
CODEX_HOME="${outside}" launch "${SCRIPT}" </dev/null
assert_eq "$(cat "${CODEX_TEST_CAPTURE}")" "$(printf '%s\n' "${outside}" '<unset>' 0)" 'standalone launch without a mapping keeps its environment'

printf 'route * personal\ndir personal codex-failover /additional/home\n' >"${config}"
CODEX_HOME="${primary}" reject "${route_error}" "${SCRIPT}" --orca app-server
printf "route * personal\ndir personal codex /invalid'home\n" >"${config}"
CODEX_HOME="${outside}" ORCA_CODEX_HOME="${outside}" reject "${route_error}" "${SCRIPT}" resume fixture-session
CODEX_HOME="${outside}" launch "${SCRIPT}" </dev/null 2>"${TMP}/stderr"
assert_eq "$(cat "${CODEX_TEST_CAPTURE}")" "$(printf '%s\n' "${outside}" '<unset>' 0)" 'standalone resolver failure keeps its environment'
assert_eq "$(cat "${TMP}/stderr")" '' 'standalone resolver failure is silent on stderr'
assert_eq "$(cat "${XDG_STATE_HOME}/agent-accounts/codex-launch.log")" $'codex-account-launch: no Codex account mapping\ncodex-account-launch: account resolver failed' 'fallback log excludes paths and arguments'

echo "codex-account-launch: ${pass} passed, ${fail} failed"
[[ "${fail}" -eq 0 ]]
