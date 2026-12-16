# Contributing

Use Bun, Node.js 24 or later, `just`, Bash, Git, and the Orca 1.4.311 CLI. If the executable is named differently or is outside `PATH`, set `ORCA_CLI` to its command name or absolute path.

```sh
just setup
just check
```

`just setup` generates the release-matched Orca declarations under `.orca/`. `just check` runs lint, TypeScript with strict checks, the worker tests through Orca's test harness, the shell tests, and offline validation of a package without ignored development files. The tests use temporary configurations and stub agent and Orca executables. CI also validates the clean checkout and rejects generated JavaScript so an old build cannot ship alongside the TypeScript source.

Keep the test fixtures synthetic. Replace account identifiers, remotes, local paths and log excerpts before opening an issue or pull request. Keep the resolver's config format compatible and exercise launch or focus behavior when changing either entry point.

## Release

1. Update the version in `orca-plugin.json` and record the changes in [CHANGELOG.md](CHANGELOG.md).
2. Merge the release PR after checks pass.
3. Tag that commit and push the tag, for example `git tag -a v0.2.0 -m v0.2.0` followed by `git push origin v0.2.0`.

A version tag triggers checks and a GitHub Release. Orca installs directly from the tag; no published registry package or generated JavaScript is required.
