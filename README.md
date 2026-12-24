# Orca Account Router

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Use different Claude Code and Codex accounts for different repositories or folders in Orca. A local mapping picks the account when you launch an agent or focus a workspace.

This is a workaround until Orca supports per-project and per-workspace accounts natively. Follow the upstream [project and workspace account PR](https://github.com/stablyai/orca/pull/62979), the Claude bot account PRs [#59811](https://github.com/stablyai/orca/pull/59811) and [#70171](https://github.com/stablyai/orca/pull/70171), and the [Claude account attribution issue](https://github.com/stablyai/orca/issues/53522).

## Install

Use Orca **1.4.311 or later** on a host with Bash and Git. Add the accounts you want to route to in Orca first. On Linux, the Orca executable may be called `orca-ide`.

```sh
orca plugin install posaune0423/orca-account-router
```

Or install from a clean local checkout.

```sh
git clone https://github.com/posaune0423/orca-account-router.git
cd orca-account-router
orca plugin install "$PWD"
```

Review the requested access, then rerun the approval command Orca prints if you agree. The plugin runs as a trusted worker with your user account's machine access. It reads workspace metadata and the local routing file, runs the bundled resolver, and invokes the Orca CLI to select Codex.

For Git installs, Orca uses the latest version tag or the default branch if there are no version tags. Append `@vX.Y.Z` to choose the initial version. `orca plugin update posaune0423.account-router` can then move that install to the latest version tag. Use `@<full-commit-sha>` to keep it fixed during updates. For a tagged version whose release workflow completed, choose a version from [GitHub Releases](https://github.com/posaune0423/orca-account-router/releases). For a local install, repeat the folder install command from the updated checkout.

The [Orca 1.4.311 worker loader](https://github.com/stablyai/orca/blob/v1.4.311/src/main/plugins/workers/child-runtime/plugin-worker-source-hooks.ts#L36-L106) transpiles the TypeScript entry directly. Both install paths use the committed source and bundled shell scripts. Keep development dependencies out of the folder passed to `install`.

## Configure account routes

Create `~/.config/agent-accounts/config` with routes and the **existing** configuration directories for your accounts. If you already use the original Account Router mapping, the same file works here. The resolver honors `$XDG_CONFIG_HOME/agent-accounts/config` and an explicit `AGENT_ACCOUNTS_FILE` override.

```text
# route <Git origin owner or *> <account alias>
route acme team
route * personal

# path <account alias> <directory prefix>
path team ~/projects/shared workspace

# dir <account alias> <claude or codex> <absolute configuration directory>
dir team claude /home/example/profiles/claude team
dir team codex /home/example/orca/codex-accounts/fixture-team/home
dir personal claude /home/example/profiles/claude personal
dir personal codex /home/example/orca/codex-accounts/fixture-personal/home
```

- The longest matching `path` wins. Matching includes subdirectories. The resolver normalizes existing paths and expands `~/` in `path` entries.
- Otherwise, `route` matches the Git `origin` owner case-insensitively. If there is no owner in the remote, a path under `$GHQ_ROOT/<host>/<owner>/` can supply it. The optional fallback defaults to `$HOME/ghq` and works without ghq installed. `route *` supplies the default.
- Omit an agent's `dir` line to leave its configuration alone. Directory values may contain spaces. Use absolute values on `dir` lines and omit quotes and inline comments there. A single quote in a configuration directory causes the resolver to reject the mapping.
- Focus-time selection needs an Orca-managed Codex directory ending in `/codex-accounts/<id>/home`. A custom `CODEX_HOME` still works for terminal launches.

For focus-time selection, the worker uses `AGENT_ACCOUNT_ORCA_CLI` or `ORCA_CLI_COMMAND` if either points to an existing Orca executable. Otherwise it checks the standard macOS app path. On another layout, set `AGENT_ACCOUNT_ORCA_CLI` to the absolute executable path in Orca's process environment.

## Route Claude chats

Keep a separate checkout of the repository in a stable location, even when the plugin was installed from GitHub. Orca uses the wrapper at this path independently of the installed plugin.

1. Record your current value under **Settings → Agents → Claude Code → Command**.
2. Enter the absolute path to `scripts/claude-account-launch.sh` in your checkout and press Enter to save it. Quote the path in the Command field if it contains spaces.
3. Ensure the real `claude` executable is on the launch environment's `PATH`.

The wrapper reads the same routing file from the chat's launch directory and starts Claude with that configuration. An Orca launch stops if the resolver returns an error. A standalone launch with a resolver error, or any launch with no Claude mapping, keeps the incoming environment and writes the fallback reason to `$XDG_STATE_HOME/agent-accounts/claude-launch.log` (default `~/.local/state/agent-accounts/claude-launch.log`). When Claude is missing from `PATH`, the wrapper exits with code 127.

### Allow Orca to switch Claude chat accounts

Add a `dir <account alias> claude-failover <absolute configuration directory>` line for each additional Orca-managed Claude account the route may use. The `dir <account alias> claude` entry supplies the primary directory. Copy the managed profile paths from `orca account list --agent claude --json`.

```text
route * personal
dir personal claude /home/example/orca/claude-profiles/primary/home
dir personal claude-failover /home/example/orca/claude-profiles/backup/home
```

In Orca, select one of the allowed accounts, enable **Automatic account switching**, and pause accounts that should stay out of rotation. For this route, the wrapper uses Orca's chat account only if it matches an allowed directory. When Orca proposes another account, the wrapper refuses the launch. Standalone launches use the primary directory. Orca handles limit tracking and session continuation.

## Behavior and limits

- For terminal launches of Claude Code and Codex, the `agent.launch.before` hook prefixes the resolved directories to the command. Both directories are passed through so agent subprocesses can inherit the route. The hook leaves the original command in place when no mapping can be applied. If that command uses the Claude wrapper, the wrapper still stops on a resolver error when Orca has injected a managed account.
- Focusing a local workspace selects only its Codex account with `orca account select --agent codex`. That selection is global to the Orca host. A missing mapping leaves the existing selection in place. A new or changed mapping can take effect on the next workspace event, and a failed selection can retry. Claude chats use the launch wrapper. With the default Claude command, new chats use Orca's selected Claude account.
- The plugin uses Orca's workspace list to confirm that a workspace is local. If Orca omits a workspace from that list, for example because the result is truncated, the plugin leaves the launch command and account selection as they are.
- Fixed Claude chat routes can differ from the account Orca records for usage and recovery. Use `claude-failover` on routes that should follow Orca's managed account selection. See [upstream #53522](https://github.com/stablyai/orca/issues/53522).
- Codex chats share Orca's app-server and reconnects can bypass the launch command. A Codex wrapper cannot reliably set the account per chat. Focus-based selection remains a workaround for the next chat.
- The plugin logs successful routes as `<agent> in <path> -> <account>` and `focused <path> -> <account>`. Logs may contain local paths and account aliases.

## Undo

Restore the previous **Claude Code → Command** value, or select **Reset** if it was the default. Uninstall the plugin using the key Orca shows in `orca plugin list`.

```sh
orca plugin uninstall posaune0423.account-router  # GitHub install
orca plugin uninstall local.account-router       # local folder install
```

If needed, reselect your previous Codex account in Orca. The routing file can remain in place.

## Develop

Use Bun, Node.js 24 or later, `just`, and the Orca 1.4.311 CLI. Run `just setup` to install locked development dependencies and generate Orca's matching types. Run `just check` for lint, strict type checking, the Orca and shell tests, and offline package validation. If your CLI is named `orca-ide`, export `ORCA_CLI=orca-ide` before running either command. See [Contributing](CONTRIBUTING.md) for the release process.
