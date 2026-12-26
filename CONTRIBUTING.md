# Contributing

## Setup

You need Windows 11, Python 3.12 and Node.js 22 or later. The server uses only the Python standard library; the packages below are development tools.

```powershell
python -m pip install -r requirements-dev.txt -r requirements-build.txt
```

## Branches

| Branch | Purpose |
|---|---|
| `main` | Released code. Installed copies update from this branch. |
| `development` | Integration between stable builds and releases. |
| `feature/stablebuild` | Target of normal pull requests. |

Create a branch from `feature/stablebuild` and open a pull request back into it. Nothing is committed directly to these three branches.

## Checks

Close `Agentorium.exe` before running the tests, because they temporarily replace `data/mission_state.json`.

```powershell
python scripts/check.py
ruff check .
actionlint
python -m unittest discover -s tests
```

CI runs the same commands on every pull request, builds `Agentorium.exe` and starts it once. The built package is attached to the workflow run for 14 days.

## Rules

- `server.py`, `hooks/mission_hook.py` and `scripts/mission_mcp.py` use only the Python standard library.
- Pass `encoding="utf-8", errors="replace"` to every `subprocess` call that uses text mode.
- Create dynamic page content with `createElement` and `textContent`, not `innerHTML`.
- Add every UI string to all files in `static/locales`.
- Never commit API keys, tokens, e-mail addresses or personal paths.

## Releasing

1. Raise the number in `VERSION`.
2. Open a pull request into `main`. CI rejects it if `VERSION` is not higher than the one on `main`.
3. After the merge, the Release workflow runs all checks again, creates the `v<version>` tag and publishes the package with checksums and build provenance.

Installed copies update from `main` as soon as the pull request is merged. They do not wait for the Release workflow, so merge only when CI is green.
