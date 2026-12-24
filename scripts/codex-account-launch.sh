#!/usr/bin/env bash
set -euo pipefail

script="${BASH_SOURCE[0]}"
[[ "${script}" == /* ]] || script="${PWD}/${script}"
while [[ -L "${script}" ]]; do
	target="$(readlink "${script}")"
	case "${target}" in
	/*) script="${target}" ;;
	*) script="${script%/*}/${target}" ;;
	esac
done

refuse() {
	printf 'codex-account-launch: %s\n' "$1" >&2
	exit 1
}

log_fallback() (
	local state_dir="${XDG_STATE_HOME:-${HOME}/.local/state}/agent-accounts"
	umask 077
	mkdir -p -- "${state_dir}" && printf 'codex-account-launch: %s\n' "$1" >>"${state_dir}/codex-launch.log"
)

orca_launch=false
check_only=false
if [[ "${1:-}" == --orca || "${1:-}" == --check-orca ]]; then
	orca_launch=true
	[[ "$1" != --check-orca ]] || check_only=true
	shift
elif [[ -n "${ORCA_CODEX_HOME:-}" ]]; then
	orca_launch=true
fi

selected_home="${CODEX_HOME:-}"
mapped_home=''
allowed_backup=false
fallback='account resolver failed'
resolver="${AGENT_ACCOUNT_RESOLVER:-}"
if [[ ! -e "${resolver}" ]]; then
	resolver="${script%/*}/agent-account.sh"
elif [[ "${resolver}" != /* ]]; then
	resolver="${PWD}/${resolver}"
fi
if resolution="$("${resolver}" --dir "${PWD}" </dev/null 2>/dev/null)"; then
	fallback='no Codex account mapping'
	while IFS= read -r line; do
		case "${line}" in
		codex=?*) mapped_home="${line#codex=}" ;;
		codex-failover=*)
			backup="${line#codex-failover=}"
			if [[ "${selected_home%/}" == "${backup%/}" ]]; then
				allowed_backup=true
			fi
			;;
		esac
	done <<<"${resolution}"
fi

if "${orca_launch}"; then
	[[ "${mapped_home}" == /* ]] || refuse 'cannot verify the Codex route for this Orca launch'
	# Orca pins CODEX_HOME on an app-server launch or a terminal resume. The
	# terminal's startup marker can still describe its earlier selection.
	if [[ "${selected_home}" != /* ]] ||
		{ [[ "${selected_home%/}" != "${mapped_home%/}" ]] && ! "${allowed_backup}"; }; then
		refuse 'Orca selected a Codex account outside this route'
	fi
	[[ -d "${selected_home}" ]] || refuse 'the selected Codex directory is unavailable'
	if "${check_only}"; then
		exit 0
	fi
	if [[ -n "${ORCA_CODEX_HOME:-}" ]]; then
		export ORCA_CODEX_HOME="${selected_home}"
	fi
elif [[ -n "${mapped_home}" ]]; then
	[[ "${mapped_home}" == /* && -d "${mapped_home}" ]] || refuse 'the primary Codex directory is unavailable'
	export CODEX_HOME="${mapped_home}"
else
	log_fallback "${fallback}" 2>/dev/null || true
fi

# Skip this file when it also appears on PATH under the name codex.
codex_executable=''
while IFS= read -r candidate; do
	[[ "${candidate}" -ef "${script}" ]] && continue
	codex_executable="${candidate}"
	break
done < <(type -aP codex)
if [[ -n "${codex_executable}" ]]; then
	exec -- "${codex_executable}" "$@"
fi

printf '%s\n' 'codex-account-launch: Codex executable not found on PATH' >&2
exit 127
