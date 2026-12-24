// Routes Claude Code and Codex to the account mapped for each repository owner.
//
// - agent.launch.before: terminal launches get the routed homes in front of the
//   command, or validate Orca's selected home for a Codex failover route.
// - workspace.changed: focusing a workspace selects its Codex account for the next chat.
//   A Codex failover route keeps an active account it allows.
//
// The bundled resolver reads the machine-local account mapping.
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { resolve as absolutePath } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import type { OrcaWorkerApi } from "orca/worker"

import { codexAccountId, launchCommand, listedPath, parseResolution, quote } from "./routing.ts"

const run = promisify(execFile)
const RESOLVE_TIMEOUT_MS = 1500
const codexLauncher = fileURLToPath(new URL("../scripts/codex-account-launch.sh", import.meta.url))

function firstExisting(candidates: readonly (string | undefined)[]) {
  return candidates.find(path => path && existsSync(path)) ?? null
}

function resolverPath() {
  const resolver = firstExisting([
    process.env.AGENT_ACCOUNT_RESOLVER,
    fileURLToPath(new URL("../scripts/agent-account.sh", import.meta.url)),
  ])
  if (!resolver) throw new Error("agent-account.sh not found; set AGENT_ACCOUNT_RESOLVER to its path")
  return absolutePath(resolver)
}

function orcaCliPath() {
  return firstExisting([
    process.env.AGENT_ACCOUNT_ORCA_CLI,
    process.env.ORCA_CLI_COMMAND,
    "/Applications/Orca.app/Contents/Resources/bin/orca",
  ])
}

async function resolve(dir: string, resolver: string) {
  const { stdout } = await run(resolver, ["--dir", dir], { timeout: RESOLVE_TIMEOUT_MS })
  return parseResolution(stdout)
}

export default function activate(orca: OrcaWorkerApi) {
  async function pathOf(id: string | null | undefined) {
    if (!id) return null
    const { workspaces } = await orca.host.call("workspace.list", {})
    return listedPath(workspaces, id)
  }

  orca.hooks.on("agent.launch.before", async (event, next) => {
    let dir: string | null = null
    let resolver: string
    let resolution
    try {
      dir = await pathOf(event.workspaceId)
      if (!dir) return undefined
      resolver = resolverPath()
      resolution = await resolve(dir, resolver)
    } catch (error) {
      if (event.agent === "codex") return { deny: "Cannot verify the Codex route for this Orca launch" }
      orca.log(`resolve failed for ${dir ?? event.workspaceId}: ${error}`)
      return undefined
    }
    if (!resolution) return undefined
    const routed = launchCommand(event.agent, event.command, resolution)
    let command = routed
    if (event.agent === "codex" && resolution.codexFailover?.length) {
      const resolverEnv = `AGENT_ACCOUNT_RESOLVER=${quote(resolver)}`
      command = `${resolverEnv} ${quote(codexLauncher)} --check-orca && ${resolverEnv} ${routed ?? event.command}`
    }
    if (command === null) return undefined
    orca.log(`${event.agent} in ${dir} -> ${resolution.account}`)
    return next({ ...event, command })
  })

  // Terminal changes also emit workspace.changed. Resolve again, but skip an identical selection.
  let selected: { path: string; accountId: string } | null = null
  let unroutable: string | null | undefined = null
  let focusRevision = 0
  let selectionInFlight: Promise<void> | undefined
  orca.events.on("workspace.changed", async ({ context }) => {
    const revision = ++focusRevision
    const id = context?.workspaceId
    try {
      const path = await pathOf(id)
      if (revision !== focusRevision) return
      if (!path) {
        selected = null
        if (id && id !== unroutable) orca.log(`focused ${id} has no local path; selection left as is`)
        unroutable = id
        return
      }
      const resolution = await resolve(path, resolverPath())
      // Read the host selection after any previous write has landed.
      await selectionInFlight
      if (revision !== focusRevision) return
      const accountId = codexAccountId(resolution?.codex)
      if (!resolution || !accountId) {
        selected = null
        return
      }
      const backups = resolution.codexFailover
      if (!backups?.length && selected?.path === path && selected.accountId === accountId) return
      const cli = orcaCliPath()
      if (!cli) throw new Error("orca CLI not found; set AGENT_ACCOUNT_ORCA_CLI to its path")
      if (backups?.length) {
        selected = null
        const { stdout } = await run(cli, ["account", "list", "--agent", "codex", "--json"], {
          timeout: RESOLVE_TIMEOUT_MS,
        })
        if (revision !== focusRevision) return
        const reply: { ok?: boolean; result?: { activeAccountId?: unknown } } = JSON.parse(stdout)
        const active = reply.result?.activeAccountId
        if (!reply.ok || (active !== null && typeof active !== "string")) {
          throw new Error("Could not read the selected Codex account")
        }
        if (active === accountId || (active !== null && backups.some(home => active === codexAccountId(home)))) {
          return
        }
      }
      selected = null
      const selection = run(cli, ["account", "select", "--agent", "codex", "--account", accountId, "--json"])
      selectionInFlight = selection.then(() => {}, () => {})
      await selection
      if (revision !== focusRevision) return
      selected = backups?.length ? null : { path, accountId }
      orca.log(`focused ${path} -> ${resolution.account}`)
    } catch (error) {
      if (revision !== focusRevision) return
      selected = null
      orca.log(`account select failed: ${error}`)
    }
  })
}
