# Spec 001: Edge Device Ops Copilot — AIoT Incident Triage & Remediation

## 1. Context & Problem Statement
Field AIoT deployments (RK3588/Jetson edge nodes) experience camera IR shifts, RTSP drops, and NPU throttling; site engineers need natural-language incident triage, daily summaries, and policy-backed remediation work orders.

## 2. Goals & Non-Goals
- **Goals**: Natural-language incident querying, daily aggregation, safety-manual-backed remediation drafting, and 21+ automated regression tests.
- **Non-Goals**: Synthetic/curated device telemetry logs only; no live site camera feeds connected.

## 3. Acceptance Criteria
- `python -m pytest -q tests/` passes 100% on `ubuntu-latest`.
