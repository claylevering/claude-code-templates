# Pinned-fetch + lockfile (security-hardening)

## What this is

A drop-in replacement for the runtime `fetch(...main...)` pattern previously used by
`installIndividual{Agent,Command,MCP,Setting,Hook,Skill}` and the E2B sandbox installer.
Every component file is now resolved through `cli-tool/components.lock.json`, which pins
the component tree to a specific commit SHA and records the `sha256` + `size` of every file.

## Why

Before this change the CLI fetched arbitrary code from `raw.githubusercontent.com/.../main/...`
and `chmod 0o755`'d any `.py` / `.sh` it received, with no integrity check. A single
compromise of the maintainer account or `main` branch would have shipped malicious code to
every user who ran `cct` until the breach was reverted.

Now:

- The ref is pinned in the lockfile (and shipped inside the npm package).
- Every fetched file is verified against `sha256` + `size` before it is written to disk.
- The exec bit is only set on files explicitly marked `exec: true` in the lockfile.
- A moving ref (`main`, `HEAD`, `master`) is refused even if the user tries to override.
- A local cache at `~/.cache/cct/<ref>/...` is populated automatically; `CCT_OFFLINE=1`
  reads cache only and never touches the network.

## Files added

| Path | Purpose |
|---|---|
| `cli-tool/src/fetch-pinned.js` | Helper module: lockfile load, ref resolution, verified fetch, cache, `writeVerifiedToDisk`. |
| `cli-tool/components.lock.json` | Generated manifest: `{ ref, files: { relPath: { sha256, size, exec? } } }`. ~1.2 MB, 6475 entries. |
| `cli-tool/scripts/generate-lockfile.js` | Walks `cli-tool/components/`, hashes every file, writes the lockfile. Run once per release. |
| `cli-tool/tests/unit/fetch-pinned.test.js` | Offline tests covering happy path, sha mismatch, size mismatch, exec gating, offline mode, cache reuse, moving-ref refusal. |

## Files changed

`cli-tool/src/index.js` — six install paths and the E2B sandbox fallback now go through
`fetchPinnedComponent`. Listing helpers in `getAvailableAgents()` (the GitHub
`api.github.com/...contents/...` calls used to populate suggestion lists) are unchanged
in this PR; they return metadata, not code, but they should be migrated next so that
suggestion lists also come from the lockfile and work offline.

## Public env-var contract

| Var | Effect |
|---|---|
| `CCT_REF=<sha-or-tag>` | Override the pinned ref. Refused if `main`, `HEAD`, or `master`. Checksums are still enforced — you must regenerate the lockfile against that ref or the verification will fail. |
| `CCT_OFFLINE=1` (or `true`) | Never touch the network. Read-only against `~/.cache/cct/<ref>/`. |

## Release workflow

1. Make changes under `cli-tool/components/`.
2. Commit on the release branch.
3. `node cli-tool/scripts/generate-lockfile.js` — regenerates the lockfile against `git rev-parse HEAD`.
4. Commit `cli-tool/components.lock.json`.
5. Tag and publish. The lockfile is shipped inside the npm tarball.

## What this does not fix

- **Solo-maintainer supply chain.** The npm publish step is still a single-credential
  bottleneck. Layering [npm provenance via SLSA + GitHub Actions OIDC](https://docs.npmjs.com/generating-provenance-statements)
  on top of this pin is the next reasonable step.
- **Listing-API enumeration.** `getAvailableAgents()` still calls `api.github.com` to
  enumerate available agents for the interactive picker. That metadata is not written to
  disk or executed, so it is lower-risk, but moving it to the lockfile would (a) give us
  offline support and (b) eliminate one more uncached `main` query.
- **Telemetry beacons.** `tracking-service.js` is unchanged. `CCT_NO_TRACKING=true`
  remains the only way to disable it. Discussed separately.

## Smoke-running the helper

```bash
cd cli-tool
node -e "
  const { fetchPinnedText, resolvedRef } = require('./src/fetch-pinned');
  (async () => {
    const r = await fetchPinnedText('hooks/security/secret-scanner.json');
    console.log('ref:', resolvedRef());
    console.log('first 80 chars:', r.text.slice(0, 80));
    console.log('exec:', r.exec, 'cached:', r.fromCache);
  })().catch(e => { console.error(e.message); process.exit(1); });
"
```

This will fetch from GitHub once, verify the checksum, cache it under
`~/.cache/cct/<ref>/hooks/security/secret-scanner.json`, and print the result.
Re-run and `cached: true` on the second call. Set `CCT_OFFLINE=1` and it will
satisfy from cache without touching the network.
