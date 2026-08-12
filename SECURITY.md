# Security Policy

## Reporting a vulnerability

Please report security issues privately via GitHub private vulnerability
reporting (Security tab of this repository) instead of opening a public issue.
We will acknowledge reports within 7 days and keep you updated on the fix.

## Security design

PulseCheck is a **local-only** diagnostic tool. It is not designed to be
deployed as a public service.

- **API key handling**: keys are held in memory in the browser and sent only to
  the local server, which forwards them to the endpoint the user configured.
  Keys are never written to `localStorage`, never stored in history, and never
  included in exported reports.
- **No credential exfiltration**: upstream redirects are never followed
  (`redirect: "manual"`), so a malicious endpoint cannot bounce the key to a
  different host. Protocol is restricted to `http:`/`https:`.
- **Bounded requests**: every upstream call has a timeout (8–30 s) and a 1 MB
  response cap; error messages returned to the UI are truncated.
- **Opt-in cost**: chat/embedding probes send minimal real requests that may
  consume API credits. Deep image/vision capability checks are opt-in and
  clearly marked.

## Scope

The tool probes arbitrary user-supplied OpenAI-compatible endpoints with the
user's own credentials. That is the intended function. If you find a way for a
malicious upstream response, a crafted URL, or a third-party contribution to
leak credentials, access local files, or make unauthorized requests, please
report it as described above.
