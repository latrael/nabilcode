# Mac app build

This fork builds the macOS desktop app with [desktop-macos.yml](../../.github/workflows/desktop-macos.yml)
on a free GitHub-hosted `macos-latest` runner. The build is unsigned and not notarized, and there is no
update feed. The upstream release, signing, relay deploy, and preview workflows are not part of this
fork.

## Cut a build

- Push a tag: `git tag v0.1.0 && git push origin v0.1.0`. The workflow builds an arm64 DMG, uploads it as a
  workflow artifact, and creates or updates the GitHub Release for that tag with the DMG attached.
- Or run it by hand: Actions, Mac app, Run workflow (or
  `gh workflow run desktop-macos.yml --ref <branch>`). A manual run only uploads the workflow artifact.

The tag name (without the `v`) is used as the app version. A manual run uses the version in
`package.json`.

## Open an unsigned app

macOS Gatekeeper blocks the first launch. Drag the app to Applications, then right-click it and choose
Open, and confirm. If macOS still refuses, run `xattr -dr com.apple.quarantine /Applications/nabilcode.app`.

## Build locally

`vp run dist:desktop:dmg:arm64` runs the same build script (`scripts/build-desktop-artifact.ts`) and writes
to `release/`. Signing is off unless you pass `--signed` with your own Apple credentials.
