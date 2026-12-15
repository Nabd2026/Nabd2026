// Prints fresh secrets for .env / Railway variables. Nothing is written to disk.
import { randomBytes } from 'node:crypto';

const kid = new Date().toISOString().slice(0, 7); // e.g. 2026-11
console.log(`ENCRYPTION_KEYS=${kid}:${randomBytes(32).toString('base64')}`);
console.log(`ENCRYPTION_KEY_CURRENT=${kid}`);
console.log(`META_WEBHOOK_VERIFY_TOKEN=${randomBytes(24).toString('base64url')}`);
console.log('# Rotation: append ",<newKid>:<newKey>" to ENCRYPTION_KEYS, switch ENCRYPTION_KEY_CURRENT, re-wrap lazily, then retire the old key.');
