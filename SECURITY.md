# Security policy

## Reporting a vulnerability

Please report security issues privately using GitHub's "Report a vulnerability" button on the Security tab of this repository. Do not open a public issue.

We aim to acknowledge reports within 3 working days.

## Scope

This project is a starter template. The guardrails in `src/guardrails.ts` are a first layer of defence, not a guarantee. Review them against your own threat model before using the code in production.

## Supported versions

Only the latest release receives fixes.

## Hardening checklist before production

- Run behind TLS (set the cert variables or terminate at a gateway).
- Set `AGENT_MEMORY_KEY` and keep it in a secret manager.
- Apply `k8s/networkpolicy.yaml` (or equivalent): the tool sandbox does not block network access.
- Ship the audit log off the host and run `npm run verify-audit` on a schedule.
- Enable GitHub secret scanning, push protection and CodeQL.
- Read `docs/THREAT_MODEL.md` for what is and is not covered.
