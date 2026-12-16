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
2. Merge the release PR after checks pass. Fetch `main` and select the full SHA of the commit you intend to release.
3. Before creating a version tag, confirm that CI passed on a push to `main` for that exact SHA. A passing pull request run can refer to a different commit.

   ```sh
   git fetch origin main
   commit=$(git rev-parse origin/main)
   gh run list --workflow ci.yml --branch main --event push --commit "$commit" \
     --status success --limit 1
   git show "$commit:orca-plugin.json" | jq -er '.version'
   ```

   Stop if there is no successful run. Check that the manifest version matches the intended tag without its `v` prefix.
4. Tag the verified commit explicitly and push that tag. For version 0.2.0, run `git tag -a v0.2.0 "$commit" -m v0.2.0` and then `git push origin refs/tags/v0.2.0`.

Orca can install and update from a version tag as soon as GitHub receives it. The tag-triggered workflow rechecks that commit and its version before publishing the GitHub Release, so the pre-push checks protect Git-based installs. A failed release run leaves the pushed tag visible. Investigate before retrying and publish fixes under a new version.
