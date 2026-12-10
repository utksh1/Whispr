# Whispr documentation

[SYSTEM_DESIGN.md](./SYSTEM_DESIGN.md) is the authoritative description of how Whispr works. If another document disagrees with it, the design document is correct and the other document should be fixed.

| Document | Purpose |
| --- | --- |
| [SYSTEM_DESIGN.md](./SYSTEM_DESIGN.md) | Goals, components, threat model, identity and keys, encryption, data model, API, delivery protocol, client architecture, deployment, operations |
| [SCALABILITY_BASELINE.md](./SCALABILITY_BASELINE.md) | How to reproduce the load test, the measured single-host baseline, alert thresholds, and what to scale when |
| [LEGACY_SUPABASE_DECOMMISSION.md](./LEGACY_SUPABASE_DECOMMISSION.md) | What was removed, what is still hosted, the optional history archive, and the approval-gated decommissioning steps (#41) |
| [17 — Forward Secrecy Evaluation](./17_Forward_Secrecy_Protocol_Evaluation.md) | Today's coarse forward secrecy and the candidate ratchet protocols (#5, open) |
| [19 — Frontend Redesign Audit](./19_Frontend_Redesign_Audit.md) | Client UI audit for the rebuild |
| [01 — Project Overview](./01_Project_Overview.md) | Product model, limits and status |
| [02 — Problem Statement](./02_Problem_Statement.md) | Privacy and security outcomes Whispr is built for |
| [03 — Core Features](./03_Core_Features.md) | P0/P1/P2 backlog, acceptance criteria, user-facing guarantees and non-guarantees |
| [12 — Pitch Notes](./12_Pitch_Notes.md) | Claims grounded in what is implemented |

The operational runbook is in [deploy/README.md](../deploy/README.md), and API configuration is in [api/README.md](../api/README.md).

**Status language:** a document says **implemented** only when code and tests exist in this repository. Anything else is labeled **planned**.

Earlier documents (Supabase setup, the old architecture, database, API and hosting plans, the demo flow and the roadmap) were superseded by the self-hosted redesign and removed. They remain in git history. The roadmap is tracked in issue [#34](https://github.com/utksh1/Whispr/issues/34).
