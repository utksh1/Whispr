# Whispr documentation

Whispr is a personal project exploring local-first, end-to-end encrypted messaging. It is under active development and has not had an independent security review. Start with the [project README](../README.md) for setup, features, and current limitations.

## Technical documentation

| Document | Use it for |
| --- | --- |
| [System design](./SYSTEM_DESIGN.md) | Architecture, threat model, identity, encryption, delivery, and data retention |
| [Forward secrecy evaluation](./17_Forward_Secrecy_Protocol_Evaluation.md) | Current protocol limitations and requirements for a future ratchet |
| [Scalability baseline](./SCALABILITY_BASELINE.md) | Reproducing the measured single-host load test and interpreting its limits |
| [API guide](../api/README.md) | Database setup, configuration, and API operation |
| [Frontend design](./FRONTEND_DESIGN.md) | Design system, components, motion, accessibility, and the measured UI quality checks |
| [Client guide](../client/README.md) | Browser setup, supported workflows, and legacy archive import |
| [Deployment guide](../deploy/README.md) | Hosting, configuration, backups, restore, and operations |
| [Legacy Supabase decommissioning](./LEGACY_SUPABASE_DECOMMISSION.md) | Inventory and steps to retire the previous hosted system, if applicable |

The system design describes the intended behavior of the current implementation. If documentation and code disagree, check the implementation and tests and update the documentation. Track future work in the repository's issues; avoid treating design proposals or test coverage as proof of a security audit.
