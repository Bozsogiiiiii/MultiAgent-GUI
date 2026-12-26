# Security policy

## Supported versions

Only the latest version on `main` receives security fixes. Installed copies update from there.

## Reporting a vulnerability

Do not open a public issue. Use [private vulnerability reporting](https://github.com/Bozsogiiiiii/MultiAgent-GUI/security/advisories/new) and include:

- the affected version
- the steps to reproduce the problem
- what an attacker could achieve

Never include real API keys, OAuth tokens or account data.

## Verifying a release

Every release has a `SHA256SUMS.txt` file and a signed build provenance. With the GitHub CLI installed:

```powershell
gh attestation verify .\Agentorium-<version>-windows.zip --repo Bozsogiiiiii/MultiAgent-GUI
```
