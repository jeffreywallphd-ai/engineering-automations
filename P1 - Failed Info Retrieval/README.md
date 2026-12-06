# P1 — Failed Product Information Retrieval

A local, dependency-free prototype for searching synthetic engineering failure records, opening their source documents, and reviewing an extractive, source-linked digest. It does not call an external AI service, use API credits, or decide product root causes.

## Run locally

Use Windows PowerShell from this folder. The process-scoped execution-policy option below does not change the machine policy:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\server.ps1
```

Open <http://127.0.0.1:5080/>. The server prints a one-run demo password for both `engineer` and `reviewer` accounts. The engineer can access Reliability and Validation records; the read-only reviewer can access Validation records only. Set `P1_ENGINEER_PASSWORD` and/or `P1_REVIEWER_PASSWORD` before starting the server to choose passwords instead. Configured passwords must be at least 12 characters.

Stop the server with Ctrl+C. Accounts, sessions, and search history are held in memory and disappear when the server stops.

## Prototype notes

- `server.ps1` provides the local HTTP API, PBKDF2 password verification, HttpOnly/SameSite session cookies, login throttling, access-group checks, search, history, and document retrieval.
- `data/records.json` contains six fictional records. All records and source documents are labeled **SYNTHETIC**.
- `wwwroot/` contains the responsive dashboard and document viewer. It renders retrieved text as text, not markup.
- The digest is a deterministic extractive/mock service. Each statement is tied to a source document. The application does not send documents or credentials to an AI vendor.

This is an instructional local prototype, not a production identity system or a security certification. Do not put confidential or real engineering data into it. For deployment, use an approved identity provider, HTTPS, durable access-controlled storage, and a formally reviewed security design.
