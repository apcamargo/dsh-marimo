<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/marimo-dark-theme.svg">
  <img alt="marimo" src="assets/marimo-light-theme.svg" width="80" height="80">
</picture>

# dsh-marimo

Share a live [marimo](https://marimo.io) notebook with your coding agent through DeepSeek Harness. The agent can start or connect to a notebook, inspect data, and edit cells while results update live.

Run `/marimo-pair` to connect the notebook's Python kernel to your session, and `/end-marimo-pair` to disconnect. While paired, a composer button named after the notebook opens it in the right-sidebar Browser.

## Install

From a git host:

```bash
dsh plugin --profile web add https://github.com/apcamargo/dsh-marimo.git
```

## Using the plugin

### `/marimo-pair`

Start marimo with `--no-token` so `/marimo-pair` can find it:

```bash
marimo edit notebook.py --no-token
```

Run `/marimo-pair` without a URL to discover servers. If only one server is reachable, the plugin pairs with it. If several are running, choose one and run:

```bash
/marimo-pair http://localhost:2718
```

To choose among open notebooks, pass a path:

```bash
/marimo-pair http://localhost:2718 --file /path/to/notebook.py
```

If sessions share a path, select the exact session ID instead:

```bash
/marimo-pair http://localhost:2718 --session <id>
```

Add `--sandbox` for a notebook with inline dependencies in a `# /// script` block, to run it in an isolated environment. If `/marimo-pair` can't find a server, it prints start-up instructions.

To switch servers, run `/end-marimo-pair`, then pair again.

`/marimo-pair status` checks the server and lists its open notebooks.

### `/end-marimo-pair`

```bash
/end-marimo-pair         # summarize and disconnect
/end-marimo-pair summary # same as default
/end-marimo-pair done    # disconnect without a summary
/end-marimo-pair status  # show pairing and server status
```

The summary covers your requests, cell changes, notebook state, and remaining notes.

## Configuration

```yaml
- id: dsh-marimo
  name: "@apcamargo/dsh-marimo"
  config:
    tokenEnvVar: MARIMO_TOKEN
    allowRemoteHosts: []
```

Set `tokenEnvVar` to change the token variable name. To connect to a remote server, add its hostname to `allowRemoteHosts`.

## Troubleshooting

If `/marimo-pair` reports "No reachable marimo server was found" while marimo is running, restart marimo with `--no-token`. If the server uses a token, pair by URL instead.

For a token-protected server, set `MARIMO_TOKEN` in the environment DeepSeek Harness runs in. marimo prints the token when it starts. Restart DeepSeek Harness after setting it, then run:

```bash
/marimo-pair http://<host>:<port>
```

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Derived from [marimo-team/marimo-pair](https://github.com/marimo-team/marimo-pair). Copyright 2026 Marimo Team, Apache-2.0.
