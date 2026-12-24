// Runs the worker as Orca would, with stub resolver and Orca CLI scripts in place of the real ones.
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { assert, mockHost, mountWorker, test } from "orca/testing"
import type { TestWorker } from "orca/testing"
import type { PluginEvents, PluginHooks } from "orca/worker"

import * as main from "./worker.ts"

const CLIENT_CLAUDE = "/x/orca/claude-profiles/fixture-claude/home"
const CLIENT_CODEX = "/x/orca/codex-accounts/fixture-codex/home"
const BACKUP_CODEX = "/x/orca/codex-accounts/fixture-backup/home"

function stubs() {
  const dir = mkdtempSync(join(tmpdir(), "account-router-"))
  const resolver = join(dir, "resolver.sh")
  const cli = join(dir, "orca")
  const log = join(dir, "cli.log")
  const activeFile = join(dir, "active")
  const listGate = join(dir, "list-gate")
  // Routes any path containing /widget/ to client, everything else to nothing.
  writeFileSync(
    resolver,
    `#!/bin/sh
case "$2" in */widget/*) printf 'account=client\\nclaude=${CLIENT_CLAUDE}\\ncodex=${CLIENT_CODEX}\\n' ;; esac
`,
  )
  const failFlag = join(dir, "fail")
  // Fails while the flag file exists, so a test can simulate `orca account select` erroring.
  writeFileSync(
    cli,
    `#!/bin/sh
[ -e "${failFlag}" ] && exit 1
echo "$*" >> "${log}"
if [ "$2" = list ]; then
  while [ -e "${listGate}" ]; do sleep .01; done
  cat "${activeFile}"
fi
`,
  )
  chmodSync(resolver, 0o755)
  chmodSync(cli, 0o755)
  const previousResolver = process.env.AGENT_ACCOUNT_RESOLVER
  const previousCli = process.env.AGENT_ACCOUNT_ORCA_CLI
  process.env.AGENT_ACCOUNT_RESOLVER = resolver
  process.env.AGENT_ACCOUNT_ORCA_CLI = cli
  const calls = () => {
    try {
      return readFileSync(log, "utf8").trim().split("\n")
    } catch {
      return []
    }
  }
  const failCli = (on: boolean) => (on ? writeFileSync(failFlag, "") : rmSync(failFlag, { force: true }))
  const cleanup = () => {
    if (previousResolver === undefined) delete process.env.AGENT_ACCOUNT_RESOLVER
    else process.env.AGENT_ACCOUNT_RESOLVER = previousResolver
    if (previousCli === undefined) delete process.env.AGENT_ACCOUNT_ORCA_CLI
    else process.env.AGENT_ACCOUNT_ORCA_CLI = previousCli
    rmSync(dir, { recursive: true, force: true })
  }
  const setActive = (id: unknown) => writeFileSync(activeFile, JSON.stringify({ ok: true, result: { activeAccountId: id } }))
  const routeWithBackup = () =>
    writeFileSync(
      resolver,
      `#!/bin/sh
case "$2" in
  */widget/*) printf 'account=fixture\\ncodex=${CLIENT_CODEX}\\ncodex-failover=${BACKUP_CODEX}\\n' ;;
  *) printf 'account=other\\ncodex=/x/orca/codex-accounts/fixture-other/home\\n' ;;
esac
`,
    )
  const holdList = () => {
    writeFileSync(listGate, "")
    return () => rmSync(listGate, { force: true })
  }
  return { dir, resolver, calls, failCli, cleanup, setActive, routeWithBackup, holdList }
}

type AgentLaunch = PluginHooks["agent.launch.before"]["event"]
type FocusContext = NonNullable<PluginEvents["workspace.changed"]["context"]>

const workspaceHost = (extra: { id: string; projectId?: string; path: string; hostId: string | null }[] = []) =>
  mockHost({
    capabilities: ["workspace:read"],
    results: {
      "workspace.list": {
        truncated: false,
        workspaces: [
          ...[
            "repo::/w/widget/be-2",
            "repo::/w/widget/be",
            "repo-a::/w/widget/be",
            "repo-c::/w/widget/web",
            "repo-b::/w/personal/app",
            "repo::/w/personal/app",
          ].map(id => ({
            id,
            kind: "worktree",
            name: "main",
            path: id.slice(id.indexOf("::") + 2),
            branch: "main",
            hostId: null,
          })),
          ...extra.map(row => ({ ...row, kind: "worktree", name: "main", branch: "main" })),
        ],
      },
    },
  })

const launch = (agent: string, workspaceId: string | null, command: string): AgentLaunch => ({
  agent,
  workspaceId,
  workspaceKind: "worktree",
  command,
  env: {},
})

test("prefixes the routed account onto agent launches in a mapped workspace", async () => {
  const { cleanup } = stubs()
  const worker = await mountWorker(main, { host: workspaceHost(), hooks: ["agent.launch.before"] })
  const event = launch("claude", "repo::/w/widget/be-2", "claude '--chrome'")
  assert.deepEqual(await worker.hooks.fire("agent.launch.before", event), {
    kind: "continue",
    event: {
      ...event,
      command:
        `CLAUDE_CONFIG_DIR='${CLIENT_CLAUDE}' ORCA_CLAUDE_INJECTED_CONFIG_DIR= ` +
        `CODEX_HOME='${CLIENT_CODEX}' ORCA_CODEX_HOME='${CLIENT_CODEX}' claude '--chrome'`,
    },
  })
  await worker.deactivate()
  cleanup()
})

test("passes launches it cannot route unchanged", async () => {
  const { cleanup } = stubs()
  const worker = await mountWorker(main, { host: workspaceHost(), hooks: ["agent.launch.before"] })
  for (const event of [
    launch("claude", "repo::/w/personal/app", "claude"),
    launch("claude", null, "claude"),
    launch("opencode", "repo::/w/widget/be-2", "opencode"),
  ]) {
    const result = await worker.hooks.fire("agent.launch.before", event)
    if (result.kind !== "continue") throw new Error(`Unexpected hook decision: ${result.reason}`)
    assert.equal(result.event.command, event.command)
  }
  await worker.deactivate()
  cleanup()
})

test("checks the shell's selected Codex home on a failover launch", async () => {
  const { dir, resolver, cleanup } = stubs()
  const worker = await mountWorker(main, { host: workspaceHost(), hooks: ["agent.launch.before"] })
  try {
    const primary = join(dir, "primary")
    const backup = join(dir, "backup")
    mkdirSync(backup)
    writeFileSync(resolver, `#!/bin/sh\nprintf 'account=fixture\\ncodex=${primary}\\ncodex-failover=${backup}\\n'\n`)
    const event = launch("codex", "repo::/w/widget/be", "sh -c 'printf %s \"$AGENT_ACCOUNT_RESOLVER\"'")
    const result = await worker.hooks.fire("agent.launch.before", event)
    if (result.kind !== "continue") throw new Error(`Unexpected hook decision: ${result.reason}`)
    assert.deepEqual(result.event.env, event.env)
    assert.equal(execFileSync("/bin/sh", ["-c", result.event.command], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        AGENT_ACCOUNT_RESOLVER: "",
        AGENT_ACCOUNTS_FILE: join(dir, "no-default-config"),
        CODEX_HOME: backup,
      },
    }), resolver)
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test("refuses a Codex terminal launch when the resolver fails", async () => {
  const { resolver, cleanup } = stubs()
  const worker = await mountWorker(main, { host: workspaceHost(), hooks: ["agent.launch.before"] })
  try {
    writeFileSync(resolver, "#!/bin/sh\nexit 1\n")
    const event = launch("codex", "repo::/w/widget/be", "codex")
    assert.deepEqual(await worker.hooks.fire("agent.launch.before", event), {
      kind: "deny",
      reason: "Cannot verify the Codex route for this Orca launch",
    })
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

// Every focus says "main" on "main", as main checkouts of different repos do: only the id tells them apart.
const focusOn =
  (worker: TestWorker) =>
  (workspaceId: string, terminals: FocusContext["terminals"] = []) =>
    worker.emit("workspace.changed", { context: { workspaceId, displayName: "main", branch: "main", terminals } })

test("focus keeps allowed Codex accounts and selects primary after an out-of-route selection", async () => {
  const { calls, setActive, routeWithBackup, cleanup } = stubs()
  const worker = await mountWorker(main, { host: workspaceHost(), events: ["workspace.changed"] })
  try {
    routeWithBackup()
    const focus = () => focusOn(worker)("repo::/w/widget/be")
    const list = "account list --agent codex --json"
    for (const id of ["fixture-codex", "fixture-backup", false]) {
      setActive(id)
      await focus()
    }
    assert.deepEqual(calls(), [list, list, list])
    setActive("fixture-outside")
    await focus()
    assert.deepEqual(calls(), [list, list, list, list, "account select --agent codex --account fixture-codex --json"])
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test("a slow failover selection read cannot override the next workspace", async () => {
  const { calls, holdList, setActive, routeWithBackup, cleanup } = stubs()
  const worker = await mountWorker(main, { host: workspaceHost(), events: ["workspace.changed"] })
  const release = holdList()
  routeWithBackup()
  setActive("fixture-outside")
  const focus = focusOn(worker)
  const previous = focus("repo::/w/widget/be")
  try {
    const list = "account list --agent codex --json"
    const deadline = Date.now() + 1_000
    while (!calls().includes(list) && Date.now() < deadline) await delay(10)
    assert.deepEqual(calls(), [list])
    await focus("repo::/w/personal/app")
    release()
    await previous
    assert.deepEqual(calls(), [list, "account select --agent codex --account fixture-other --json"])
  } finally {
    release()
    await previous
    await worker.deactivate()
    cleanup()
  }
})

test("selects the focused workspace's Codex account once per workspace", async () => {
  const { calls, cleanup } = stubs()
  const worker = await mountWorker(main, { host: workspaceHost(), events: ["workspace.changed"] })
  const focus = focusOn(worker)

  await focus("repo-a::/w/widget/be")
  await focus("repo-a::/w/widget/be", [{ id: "t1" }])
  await focus("repo-b::/w/personal/app")
  assert.deepEqual(calls(), ["account select --agent codex --account fixture-codex --json"])
  await worker.deactivate()
  cleanup()
})

test("selects again when focus returns to a workspace after another one", async () => {
  const { calls, cleanup } = stubs()
  const worker = await mountWorker(main, { host: workspaceHost(), events: ["workspace.changed"] })
  const focus = focusOn(worker)

  await focus("repo-a::/w/widget/be")
  await focus("repo-c::/w/widget/web")
  await focus("repo-a::/w/widget/be")
  assert.equal(calls().length, 3)
  await worker.deactivate()
  cleanup()
})

// Folder workspaces carry `folder:<id>` ids with no path; Orca's workspace list holds the path.
const folderHost = () =>
  mockHost({
    capabilities: ["workspace:read"],
    results: {
      "workspace.list": {
        truncated: false,
        workspaces: [
          { id: "folder:f1", kind: "folder", name: "Bot", path: "/w/widget/bot", branch: null, hostId: null },
        ],
      },
    },
  })

test("selects only Codex when focus moves to a mapped folder workspace", async () => {
  const { calls, cleanup } = stubs()
  const worker = await mountWorker(main, { host: folderHost(), events: ["workspace.changed"] })
  await focusOn(worker)("folder:f1")
  assert.deepEqual(calls(), ["account select --agent codex --account fixture-codex --json"])
  await worker.deactivate()
  cleanup()
})

test("routes both agents' launches in a folder workspace through Orca's workspace list", async () => {
  const { cleanup } = stubs()
  const worker = await mountWorker(main, { host: folderHost(), hooks: ["agent.launch.before"] })
  for (const agent of ["claude", "codex"]) {
    const event = launch(agent, "folder:f1", agent)
    assert.deepEqual(await worker.hooks.fire("agent.launch.before", event), {
      kind: "continue",
      event: {
        ...event,
        command:
          `CLAUDE_CONFIG_DIR='${CLIENT_CLAUDE}' ORCA_CLAUDE_INJECTED_CONFIG_DIR= ` +
          `CODEX_HOME='${CLIENT_CODEX}' ORCA_CODEX_HOME='${CLIENT_CODEX}' ${agent}`,
      },
    })
  }
  await worker.deactivate()
  cleanup()
})

test("ignores focus that names no local workspace path", async () => {
  const { calls, cleanup } = stubs()
  const worker = await mountWorker(main, { host: folderHost(), events: ["workspace.changed"] })
  await worker.emit("workspace.changed", { context: null })
  await worker.emit("workspace.changed", { context: { displayName: "main", branch: "main", terminals: [] } })
  await focusOn(worker)("folder:gone")
  assert.deepEqual(calls(), [])
  await worker.deactivate()
  cleanup()
})

test("retries the selection for the same workspace after a failed select", async () => {
  const { calls, failCli, cleanup } = stubs()
  const worker = await mountWorker(main, { host: workspaceHost(), events: ["workspace.changed"] })
  const focus = () => focusOn(worker)("repo-a::/w/widget/be")

  failCli(true)
  await focus()
  assert.deepEqual(calls(), [])
  failCli(false)
  await focus()
  assert.deepEqual(calls(), ["account select --agent codex --account fixture-codex --json"])
  await worker.deactivate()
  cleanup()
})

test("checks the host even when a worktree ID contains a path", async () => {
  const { calls, cleanup } = stubs()
  const path = "/w/widget/shared"
  const host = workspaceHost([
    { id: "identity:wt2:ssh:fixture", projectId: "remote", path, hostId: "ssh:fixture" },
    { id: "identity:wt2:local:fixture", projectId: "local", path, hostId: "local" },
  ])
  const worker = await mountWorker(main, { host, hooks: ["agent.launch.before"], events: ["workspace.changed"] })
  try {
    for (const id of [`remote::${path}`, "identity:wt2:ssh:fixture", `unknown::${path}`]) {
      const event = launch("claude", id, "claude")
      assert.deepEqual(await worker.hooks.fire("agent.launch.before", event), { kind: "continue", event })
      await focusOn(worker)(id)
    }
    assert.deepEqual(calls(), [])

    const event = launch("codex", `local::${path}`, "codex")
    assert.deepEqual(await worker.hooks.fire("agent.launch.before", event), {
      kind: "continue",
      event: {
        ...event,
        command:
          `CLAUDE_CONFIG_DIR='${CLIENT_CLAUDE}' ORCA_CLAUDE_INJECTED_CONFIG_DIR= ` +
          `CODEX_HOME='${CLIENT_CODEX}' ORCA_CODEX_HOME='${CLIENT_CODEX}' codex`,
      },
    })
    await focusOn(worker)("identity:wt2:local:fixture")
    assert.deepEqual(calls(), ["account select --agent codex --account fixture-codex --json"])
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test("selects again on returning from a focus with no local path", async () => {
  const { calls, cleanup } = stubs()
  const worker = await mountWorker(main, { host: workspaceHost(), events: ["workspace.changed"] })
  try {
    const focus = focusOn(worker)
    await focus("repo-a::/w/widget/be")
    await focus("folder:gone")
    assert.deepEqual(calls(), ["account select --agent codex --account fixture-codex --json"])
    await focus("repo-a::/w/widget/be")
    assert.deepEqual(calls(), [
      "account select --agent codex --account fixture-codex --json",
      "account select --agent codex --account fixture-codex --json",
    ])
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test("applies an added or changed Codex route on the next focus event for the same path", async () => {
  const { calls, resolver, cleanup } = stubs()
  const worker = await mountWorker(main, { host: workspaceHost(), events: ["workspace.changed"] })
  try {
    const focus = () => focusOn(worker)("repo-b::/w/personal/app")
    const routeTo = (id: string) =>
      writeFileSync(resolver, `#!/bin/sh\nprintf 'account=personal\\ncodex=/profiles/codex-accounts/${id}/home\\n'\n`)
    await focus()
    assert.deepEqual(calls(), [])
    routeTo("fixture-first")
    await focus()
    assert.deepEqual(calls(), ["account select --agent codex --account fixture-first --json"])
    routeTo("fixture-second")
    await focus()
    assert.deepEqual(calls(), [
      "account select --agent codex --account fixture-first --json",
      "account select --agent codex --account fixture-second --json",
    ])
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test("logs the exact launch and focus messages", async () => {
  const { cleanup } = stubs()
  const worker = await mountWorker(main, { host: workspaceHost(), hooks: ["agent.launch.before"], events: ["workspace.changed"] })
  try {
    const path = "/w/widget/be"
    for (const agent of ["claude", "codex"]) {
      await worker.hooks.fire("agent.launch.before", launch(agent, `repo::${path}`, agent))
    }
    await focusOn(worker)(`repo::${path}`)
    assert.deepEqual(worker.logs, [
      "claude in /w/widget/be -> client",
      "codex in /w/widget/be -> client",
      "focused /w/widget/be -> client",
    ])
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test("uses the bundled resolver when no override is set", async () => {
  const { dir, cleanup } = stubs()
  const previousConfig = process.env.AGENT_ACCOUNTS_FILE
  try {
    delete process.env.AGENT_ACCOUNT_RESOLVER
    const config = join(dir, "config")
    writeFileSync(config, "route * personal\ndir personal claude /profiles/personal/home\n")
    process.env.AGENT_ACCOUNTS_FILE = config
    const worker = await mountWorker(main, {
      host: workspaceHost([{ id: `repo::${dir}`, path: dir, hostId: null }]),
      hooks: ["agent.launch.before"],
    })
    try {
      const event = launch("claude", `repo::${dir}`, "claude")
      assert.deepEqual(await worker.hooks.fire("agent.launch.before", event), {
        kind: "continue",
        event: {
          ...event,
          command: "CLAUDE_CONFIG_DIR='/profiles/personal/home' ORCA_CLAUDE_INJECTED_CONFIG_DIR= claude",
        },
      })
    } finally {
      await worker.deactivate()
    }
  } finally {
    if (previousConfig === undefined) delete process.env.AGENT_ACCOUNTS_FILE
    else process.env.AGENT_ACCOUNTS_FILE = previousConfig
    cleanup()
  }
})
