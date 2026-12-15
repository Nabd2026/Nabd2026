# Direct QR implementation — external technical references

These sources were consulted on 2026-12-16 while implementing the explicitly requested, unofficial linked-device flow. They are engineering references, not an endorsement by WhatsApp or Meta.

- Baileys official repository: https://github.com/WhiskeySockets/Baileys
  - The repository explicitly says the library is not affiliated with or authorized by WhatsApp, warns against installing from `master`, and recommends NPM releases.
  - Its README says use version 7.2.2 or later because 7.1.1–7.2.1 have a critical vulnerability; this implementation pins the compatible release line beginning at 7.2.3.
  - The maintainers discourage spam, stalking, and bulk or automated messaging.
- Baileys official data-store guide: https://baileys.wiki/concepts/data-store
  - Baileys is a stateless WebSocket client; applications must persist auth state and maintain chat/message stores themselves. Signal keys should be treated like an SSH private key.
- Baileys v7 migration guide: https://baileys.wiki/migration/v7
  - v7 is ESM-only; new LID-related key types include `lid-mapping`, `device-list`, and `tctoken`; history sync and message store are application responsibilities. The guide describes Coexistence support as experimental.
- Baileys multi-file auth-state source: https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/src/Utils/use-multi-file-auth-state.ts
  - This implementation uses `BufferJSON` for serialization and a typed async key store; the upstream source itself says file-based state is not recommended for production.

Known implementation boundary: the current change implements QR pairing, encrypted session persistence, lifecycle status, and disconnect only. It does not yet import message history, ingest live messages into NABD conversations/rules, or send messages through the linked-device socket. Existing Meta Cloud API actions remain separate and reject the new type because it has no Meta token or phone-number ID. Do not describe linked-device pairing as full chat integration.
