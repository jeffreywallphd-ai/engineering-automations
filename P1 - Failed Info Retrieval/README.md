# P1 — Failed Product Information Retrieval

A local, dependency-free prototype for searching synthetic engineering failure records, opening their source documents, and reviewing an extractive, source-linked digest. It does not call an external AI service, use API credits, or decide product root causes.

## Run locally

Start the app with `start.cmd`. It detects the operating system and loads the matching server file:

| OS | How to start | Server file it loads |
| --- | --- | --- |
| Windows | Double-click `start.cmd`, or run `.\start.cmd` in this folder | `server.ps1` (Windows PowerShell) |
| macOS | Run `sh start.cmd` in Terminal from this folder | `server.pl` (the Perl that ships with macOS) |

Neither needs anything installed. On Windows the launcher passes a process-scoped execution-policy option that does not change the machine policy. Add `-Port 5081` to use another port, for example `sh start.cmd -Port 5081`.

You can also start a server file directly:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\server.ps1
```

```sh
perl server.pl
```

Open <http://127.0.0.1:5080/>. The server prints a one-run demo password for both `engineer` and `reviewer` accounts. The engineer can access Reliability and Validation records; the read-only reviewer can access Validation records only. Set `P1_ENGINEER_PASSWORD` and/or `P1_REVIEWER_PASSWORD` before starting the server to choose passwords instead. Configured passwords must be at least 12 characters.

Stop the server with Ctrl+C. Accounts, sessions, and search history are held in memory and disappear when the server stops.

## Prototype notes

- `start.cmd` is the launcher. The same file runs as a batch file on Windows and as a shell script on macOS, and starts the server file for that operating system.
- `server.ps1` (Windows) and `server.pl` (macOS) are two versions of one server: the local HTTP API, PBKDF2 password verification, HttpOnly/SameSite session cookies, login throttling, access-group checks, search, history, and document retrieval. Keep them in step when either changes.
- `data/records.json` contains six fictional records. All records and source documents are labeled **SYNTHETIC**.
- `wwwroot/` contains the responsive dashboard and document viewer. It renders retrieved text as text, not markup.
- The digest is a deterministic extractive/mock service. Each statement is tied to a source document. The application does not send documents or credentials to an AI vendor.

This is an instructional local prototype, not a production identity system or a security certification. Do not put confidential or real engineering data into it. For deployment, use an approved identity provider, HTTPS, durable access-controlled storage, and a formally reviewed security design.
