# Security Policy

## Reporting a vulnerability

Please do not open public GitHub issues for suspected security vulnerabilities.

Instead, report vulnerabilities privately to:

- security@switchbord.ai

If you do not receive an acknowledgement within 3 business days, follow up through the primary project contact channel you already have with GBVAI.

## What to include

Please include as much of the following as possible:

- affected component or file path
- reproduction steps or proof of concept
- impact assessment
- whether the issue is auth, data exposure, privilege escalation, injection, secret handling, webhook verification, or infrastructure related
- any suggested mitigations

## Scope hints for this repo

Areas likely to matter most:

- webhook verification and replay flows
- workspace access and bootstrap logic
- provider credential storage and rotation
- Supabase auth, RLS, and service-key handling
- outbox dispatch and queue ownership
- API key handling and internal endpoints

## Disclosure expectations

- Please give us a reasonable window to investigate and remediate before public disclosure.
- We may ask for clarification or verification help during triage.
- We will aim to acknowledge reports quickly and keep reporters informed of disposition.

## Supported posture

This repository is still moving toward public alpha readiness. Some surfaces are production-oriented, some are still hardening. If you are unsure whether something is in scope, report it anyway.
