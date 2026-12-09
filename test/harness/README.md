# Browser regression harness

Checks the voxel world's rebuild behaviour: world completeness, chunk-seam
continuity, stale geometry, GPU/JS resource recovery, editing and collision.
No third-party dependencies.

## Run

```sh
node test/mesh-logic.test.mjs                 # meshing/AO/seam logic, no browser
node test/harness/run.mjs . accept            # behaviour suite in a real browser
node test/harness/run.mjs . key               # real E-key rebuilds + frame time
node test/harness/run.mjs . seam              # screenshots for visual inspection
```

The runner starts a local static server, launches a headless Chromium-based
browser with a throwaway profile, and drives the page through
`window.__boxel` (a small read-only handle exposed by `src/main.js`).
Screenshots and a summary are written to `test/harness/out/`.

Pick a browser with `--browser=<path>` or `BOXEL_BROWSER`. When the browser is
started inside a restricted sandbox it may fail to open its DevTools port; run
the harness directly (not through a sandboxed shell) in that case.

## What it asserts

- The terrain grid is a complete 7x7 square of chunks (no missing ring at the
  world edge), plus the portal chunk.
- Meshing is neighbour-aware: a face shared by two chunks is drawn once, and
  ambient occlusion sees occluders across the seam.
- After rapid rebuilds every mesh is stamped with the latest generation and a
  fresh rebuild produces identical geometry (no stale outline).
- GL object counts return to their boot-time baseline after 20 rebuilds.
- Rebuild CPU cost and idle frame time do not grow with rebuild history.
- Clicking places blocks in the freshly generated terrain and the edit is
  remeshed on the next frame.
- The player lands on the new terrain after being dropped onto it.
- The portal frame and its interior survive generations and are edit-protected.
