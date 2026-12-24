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

log_fallback() (
	local state_dir="${XDG_STATE_HOME:-${HOME}/.local/state}/agent-accounts"
	umask 077
	mkdir -p -- "${state_dir}" && printf 'claude-account-launch: %s\n' "$1" >>"${state_dir}/claude-launch.log"
)

selected_home="${CLAUDE_CONFIG_DIR:-}"
injected_home="${ORCA_CLAUDE_INJECTED_CONFIG_DIR:-}"
entrypoint="${CLAUDE_CODE_ENTRYPOINT:-}"
orca_launch=false
if [[ "${entrypoint}" == orca || -n "${injected_home}" ]]; then
	orca_launch=true
fi

fallback='account resolver failed'
if resolution="$("${script%/*}/agent-account.sh" --dir "${PWD}" </dev/null 2>/dev/null)"; then
	fallback='no Claude account mapping'
	mapped_home=''
	failover_enabled=false
	allowed_backup=false
	while IFS= read -r line; do
		case "${line}" in
		claude=?*) mapped_home="${line#claude=}" ;;
		claude-failover=*)
			failover_enabled=true
			if [[ "${selected_home}" == /* && "${selected_home}" == "${line#claude-failover=}" ]]; then
				allowed_backup=true
			fi
			;;
		esac
	done <<<"${resolution}"
	if "${failover_enabled}" && [[ "${mapped_home}" != /* ]]; then
		printf '%s\n' 'claude-account-launch: Claude failover requires an absolute primary directory' >&2
		exit 1
	fi
	if "${failover_enabled}" && "${orca_launch}"; then
		# A targeted Orca chat launch pins CLAUDE_CONFIG_DIR without updating the global marker.
		if [[ "${entrypoint}" != orca && "${injected_home}" != "${selected_home}" ]] ||
			{ [[ "${selected_home}" != "${mapped_home}" ]] && ! "${allowed_backup}"; }; then
			printf '%s\n' 'claude-account-launch: Orca selected a Claude account outside this route' >&2
			exit 1
		fi
		fallback=''
	elif [[ -n "${mapped_home}" ]]; then
		export CLAUDE_CONFIG_DIR="${mapped_home}"
		unset ORCA_CLAUDE_INJECTED_CONFIG_DIR
		fallback=''
	fi
elif "${orca_launch}"; then
	printf '%s\n' 'claude-account-launch: cannot verify the Claude route for this Orca launch' >&2
	exit 1
fi
if [[ -n "${fallback}" ]]; then
	log_fallback "${fallback}" 2>/dev/null || true
fi

# Compare file identity so an alias named claude can appear before the real CLI on PATH.
claude_executable=''
while IFS= read -r candidate; do
	[[ "${candidate}" -ef "${script}" ]] && continue
	claude_executable="${candidate}"
	break
done < <(type -aP claude)
if [[ -n "${claude_executable}" ]]; then
	exec -- "${claude_executable}" "$@"
fi

printf '%s\n' 'claude-account-launch: Claude executable not found on PATH' >&2
exit 127
