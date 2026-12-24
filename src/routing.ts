// Pure routing rules for the account-router worker. The resolver
// (scripts/agent-account.sh) decides the account; this module only turns its
// answer into what Orca needs: a launch command or a Codex account id.

export type Resolution = {
  account: string
  claude?: string
  codex?: string
  codexFailover?: string[]
}

type Workspace = { id: string; path: string; hostId: string | null; projectId?: string | null }

const ROUTED_AGENTS = new Set(["claude", "codex"])

/** Parses the resolver's primary directories and Codex failover list. */
export function parseResolution(stdout: string): Resolution | null {
  const result: Resolution = { account: "" }
  for (const line of stdout.split("\n")) {
    const eq = line.indexOf("=")
    if (eq <= 0) continue
    const key = line.slice(0, eq)
    const value = line.slice(eq + 1)
    if (key === "account" || key === "claude" || key === "codex") result[key] = value
    if (key === "codex-failover") (result.codexFailover ??= []).push(value)
  }
  return result.account ? result : null
}

/** Orca's worktree ids look like `<repo id>::<absolute path>`; other ids carry no path. */
export function workspacePath(workspaceId: string | null | undefined) {
  if (typeof workspaceId !== "string") return null
  const sep = workspaceId.indexOf("::")
  if (sep < 0) return null
  const path = workspaceId.slice(sep + 2)
  return path.startsWith("/") ? path : null
}

/** Path of the workspace `workspace.list` gives this id, when it lives on this machine. */
export function listedPath(workspaces: readonly Workspace[], id: string) {
  // The launch hook can send a raw worktree id while the list uses an identity id.
  const rawPath = workspacePath(id)
  const ws = workspaces.find(row => row.id === id) ?? workspaces.find(row =>
    row.projectId && row.path === rawPath && id === `${row.projectId}::${rawPath}`,
  )
  if (!ws || (ws.hostId !== null && ws.hostId !== "local")) return null
  return ws.path?.startsWith("/") ? ws.path : null
}

export const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

/**
 * The launch command with both config directories set in front of it, or null to leave it.
 * Both are set for either agent so agents it starts (Codex from Claude, say) use the same account.
 * `ORCA_CLAUDE_INJECTED_CONFIG_DIR=` makes Orca's `claude` shell function honour our directory
 * instead of re-reading its own account pointer.
 */
export function launchCommand(agent: string, command: string, resolution: Resolution | null) {
  if (!ROUTED_AGENTS.has(agent) || !resolution) return null
  const { claude, codex } = resolution
  if ([claude, codex].some(dir => dir?.includes("'"))) return null
  const prefix = []
  if (claude) prefix.push(`CLAUDE_CONFIG_DIR=${quote(claude)}`, "ORCA_CLAUDE_INJECTED_CONFIG_DIR=")
  // Codex itself keeps the home Orca chose. Other agents still pass the primary to children.
  if (codex && (agent !== "codex" || !resolution.codexFailover?.length)) {
    prefix.push(`CODEX_HOME=${quote(codex)}`, `ORCA_CODEX_HOME=${quote(codex)}`)
  }
  return prefix.length ? `${prefix.join(" ")} ${command}` : null
}

/** The Codex account id when its directory is managed by Orca. */
export function codexAccountId(home: string | undefined) {
  return home?.match(/\/codex-accounts\/([^/]+)\/home\/?$/)?.[1] ?? null
}
