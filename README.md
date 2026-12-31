# upload-multiple-artifacts-github-actions

Upload multiple independently downloadable GitHub Actions artifacts in a single step using `@actions/artifact` on `node24`.

GitHub's `actions/upload-artifact` uploads one artifact per step, which forces static per-app steps or a single combined zip. This repository provides two focused flavors:

1. **Directory flavor** (`grunz84/upload-multiple-artifacts-github-actions@v1`): uploads every immediate child file and subdirectory of a directory as its own artifact named after the entry.
2. **Moon flavor** (`grunz84/upload-multiple-artifacts-github-actions/moon@v1`): queries `moon query projects` dynamically and uploads each matching project's task outputs as an independent artifact named after the Moon project ID.

## Usage

### 1. Directory Flavor

```yaml
- name: Upload build artifacts
  id: upload
  uses: grunz84/upload-multiple-artifacts-github-actions@v1
  with:
    path: dist/artifacts
    retention-days: 7
```

Given:

```text
dist/artifacts/
├── api-server        # uploaded as artifact "api-server"
└── web-app/          # uploaded as artifact "web-app"
    ├── index.html
    └── assets/app.js
```

#### Inputs (Directory Flavor)

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `path` | Yes | — | Directory whose immediate child files and subdirectories become individual artifacts. |
| `retention-days` | No | `''` | Integer `1`–`90`. Leave empty to use the repository default. |
| `include-hidden-files` | No | `'false'` | Include dot-prefixed entries and nested hidden files. |
| `if-no-files-found` | No | `'error'` | Behavior when `path` is missing or has no eligible entries: `error`, `warn`, or `ignore`. |

### 2. Moon Flavor

```yaml
- name: Upload Moon build artifacts
  id: upload
  uses: grunz84/upload-multiple-artifacts-github-actions/moon@v1
  with:
    retention-days: 7
```

Requires `moon` on `PATH` and tasks already built before this step runs. Output paths stay in each project's `moon.yml` instead of being duplicated in workflow YAML.

#### Inputs (Moon Flavor)

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `layer` | No | `'application'` | Moon `--layer` filter. Set to `''` to query all layers. |
| `task` | No | `'build'` | Exact Moon task ID whose `outputFiles` are uploaded. |
| `working-directory` | No | `'.'` | Workspace directory resolved against `GITHUB_WORKSPACE` (or `cwd`). |
| `retention-days` | No | `''` | Integer `1`–`90`. Leave empty to use the repository default. |
| `include-hidden-files` | No | `'true'` | Include dot-prefixed files and directories inside output directories (for example `.well-known/`). |
| `if-no-files-found` | No | `'error'` | Behavior when zero artifacts are discovered: `error`, `warn`, or `ignore`. |

## Outputs (Both Flavors)

| Output | Description |
| --- | --- |
| `artifacts` | JSON array of uploaded artifacts: `[{"name":"web-app","id":123,"size":4096}]` (or `[]` when skipped via `warn`/`ignore`). |

## Development

```bash
npm ci
npm run bundle
npm test
```

Committed bundles in `dist/` are verified in CI via `npm run bundle && git diff --exit-code dist/`.
