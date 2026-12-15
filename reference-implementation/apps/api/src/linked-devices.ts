import {
  BufferJSON, Browsers, DisconnectReason, initAuthCreds, makeWASocket, proto,
  type AuthenticationCreds, type AuthenticationState, type SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import { decryptSecret, encryptSecret, type Envelope, type Keyring } from '@nabd/core';
import { withTenant, type Pool } from '@nabd/db';
import pino from 'pino';

type Status = 'LINKED_DEVICE_CONNECTING' | 'LINKED_DEVICE_QR_PENDING' | 'LINKED_DEVICE_CONNECTED' | 'DEGRADED' | 'REAUTH_REQUIRED' | 'FAILED' | 'DISCONNECTED';
type Snapshot = { status: Status; qr: string | null };
type PersistedAuth = { creds: AuthenticationCreds; records: [string, [string, unknown][]][] };
type Entry = {
  key: string;
  tenantId: string;
  connectionId: string;
  socket: ReturnType<typeof makeWASocket>;
  snapshot: Snapshot;
  qrIssuedAt: number | null;
  qrTimer: ReturnType<typeof setTimeout> | null;
  stopped: boolean;
  saveChain: Promise<void>;
};

const AUTH_AAD = (tenantId: string, connectionId: string) => `tenant:${tenantId}:connection:${connectionId}:linked_device_auth`;
const MAX_AUTH_STATE_BYTES = 16 * 1024 * 1024;
const sessionKey = (tenantId: string, connectionId: string) => `${tenantId}:${connectionId}`;

/**
 * Direct linked-device sessions are an experimental, unofficial WhatsApp Web transport.
 * QR payloads exist only in this process and are returned only to an authenticated tenant user.
 * Long-lived Signal credentials are envelope-encrypted with the same tenant/connection-bound
 * AES-256-GCM keyring used for the project's other secrets. JIDs are never presented as phone numbers.
 */
export class LinkedDeviceManager {
  readonly #pool: Pool;
  readonly #keyring: Keyring;
  readonly #sessions = new Map<string, Entry>();
  readonly #starting = new Map<string, Promise<Snapshot>>();
  readonly #reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #reconnectAttempts = new Map<string, number>();
  readonly #logger = pino({ level: 'silent' });

  constructor(pool: Pool, keyring: Keyring) {
    this.#pool = pool;
    this.#keyring = keyring;
  }

  async ensure(tenantId: string, connectionId: string): Promise<Snapshot> {
    return this.start(tenantId, connectionId);
  }

  /** Restore all non-terminal linked-device sessions for one tenant after an API restart. */
  async restoreTenant(tenantId: string): Promise<void> {
    const rows = (await withTenant(this.#pool, tenantId, (c) => c.query(
      `SELECT id FROM whatsapp_connections
       WHERE account_type = 'WHATSAPP_LINKED_DEVICE'
         AND status NOT IN ('DISCONNECTED', 'CANCELLED', 'FAILED', 'REAUTH_REQUIRED')`,
    ))).rows as { id: string }[];
    await Promise.all(rows.map(({ id }) => this.ensure(tenantId, id).catch(() => undefined)));
  }

  start(tenantId: string, connectionId: string, existingEnvelope?: Envelope | null): Promise<Snapshot> {
    const key = sessionKey(tenantId, connectionId);
    const current = this.#sessions.get(key);
    if (current) return Promise.resolve(current.snapshot);
    const starting = this.#starting.get(key);
    if (starting) return starting;

    const operation = this.#start(tenantId, connectionId, existingEnvelope)
      .finally(() => { if (this.#starting.get(key) === operation) this.#starting.delete(key); });
    this.#starting.set(key, operation);
    return operation;
  }

  async #start(tenantId: string, connectionId: string, existingEnvelope?: Envelope | null): Promise<Snapshot> {
    const key = sessionKey(tenantId, connectionId);
    const reconnectTimer = this.#reconnectTimers.get(key);
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      this.#reconnectTimers.delete(key);
    }
    const saved = existingEnvelope === undefined ? await this.#loadEnvelope(tenantId, connectionId) : existingEnvelope;
    const keyMap = new Map<string, Map<string, unknown>>();
    let creds = initAuthCreds();
    if (saved) {
      try {
        const raw = decryptSecret(saved, this.#keyring, AUTH_AAD(tenantId, connectionId));
        if (Buffer.byteLength(raw, 'utf8') > MAX_AUTH_STATE_BYTES) throw new Error('AUTH_STATE_TOO_LARGE');
        const parsed = JSON.parse(raw, BufferJSON.reviver) as PersistedAuth;
        if (!parsed?.creds || !Array.isArray(parsed.records)) throw new Error('INVALID_AUTH_STATE');
        creds = parsed.creds;
        for (const [type, records] of parsed.records) keyMap.set(type, new Map(records));
      } catch {
        await this.#setStatus(tenantId, connectionId, 'REAUTH_REQUIRED', null, null, null, 'AUTH_STATE_UNAVAILABLE');
        throw new Error('LINKED_DEVICE_AUTH_UNAVAILABLE');
      }
    }

    let entry!: Entry;
    const persist = (): Promise<void> => {
      const state: PersistedAuth = {
        creds,
        records: [...keyMap.entries()].map(([type, records]) => [type, [...records.entries()]]),
      };
      const plaintext = JSON.stringify(state, BufferJSON.replacer);
      if (Buffer.byteLength(plaintext, 'utf8') > MAX_AUTH_STATE_BYTES) return Promise.reject(new Error('AUTH_STATE_TOO_LARGE'));
      const encrypted = encryptSecret(plaintext, this.#keyring, AUTH_AAD(tenantId, connectionId));
      entry.saveChain = entry.saveChain.catch(() => undefined).then(() => withTenant(this.#pool, tenantId, (c) => c.query(
        `UPDATE whatsapp_connections SET linked_device_auth_enc = $2::jsonb, updated_at = now()
         WHERE id = $1 AND account_type = 'WHATSAPP_LINKED_DEVICE'`, [connectionId, JSON.stringify(encrypted)],
      )).then(() => undefined));
      return entry.saveChain;
    };

    const auth: AuthenticationState = {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]): Promise<{ [id: string]: SignalDataTypeMap[T] }> => {
          const records = keyMap.get(type);
          const result: { [id: string]: SignalDataTypeMap[T] } = {};
          for (const id of ids) {
            const value = records?.get(id);
            if (value !== undefined) {
              result[id] = (type === 'app-state-sync-key'
                ? proto.Message.AppStateSyncKeyData.create(value as object)
                : value) as SignalDataTypeMap[T];
            }
          }
          return result;
        },
        set: async (data) => {
          for (const [type, updates] of Object.entries(data) as [string, Record<string, unknown | null>][]) {
            let records = keyMap.get(type);
            if (!records) { records = new Map(); keyMap.set(type, records); }
            for (const [id, value] of Object.entries(updates)) {
              if (value === null || value === undefined) records.delete(id);
              else records.set(id, value);
            }
          }
          await persist();
        },
        clear: async () => { keyMap.clear(); await persist(); },
      },
    };

    const socket = makeWASocket({
      auth,
      browser: Browsers.ubuntu('Chrome'),
      printQRInTerminal: false,
      syncFullHistory: false,
      markOnlineOnConnect: false,
      logger: this.#logger,
    });
    entry = { key, tenantId, connectionId, socket, snapshot: { status: 'LINKED_DEVICE_CONNECTING', qr: null }, qrIssuedAt: null, qrTimer: null, stopped: false, saveChain: Promise.resolve() };
    this.#sessions.set(key, entry);
    try {
      await this.#setStatus(tenantId, connectionId, 'LINKED_DEVICE_CONNECTING', null, null, null, null);
    } catch (error) {
      entry.stopped = true;
      this.#sessions.delete(key);
      socket.end(new Error('SESSION_INIT_FAILED'));
      throw error;
    }

    socket.ev.on('creds.update', (update) => {
      if (entry.stopped) return;
      Object.assign(creds, update);
      void persist().catch(() => this.#markFailure(entry, 'AUTH_STATE_SAVE_FAILED'));
    });
    socket.ev.on('connection.update', (update) => {
      if (entry.stopped) return;
      if (update.qr) {
        if (entry.qrTimer) clearTimeout(entry.qrTimer);
        entry.snapshot = { status: 'LINKED_DEVICE_QR_PENDING', qr: update.qr };
        const issuedAt = entry.qrIssuedAt = Date.now();
        entry.qrTimer = setTimeout(() => {
          if (entry.qrIssuedAt !== issuedAt) return;
          entry.snapshot = { status: 'LINKED_DEVICE_QR_PENDING', qr: null };
          entry.qrIssuedAt = null;
          entry.qrTimer = null;
        }, 60_000);
        entry.qrTimer.unref();
        void this.#setStatus(tenantId, connectionId, 'LINKED_DEVICE_QR_PENDING', null, null, null, null)
          .catch(() => this.#markFailure(entry, 'STATUS_SAVE_FAILED'));
      }
      if (update.connection === 'open') {
        const jid = socket.user?.id ?? creds.me?.id ?? null;
        entry.snapshot = { status: 'LINKED_DEVICE_CONNECTED', qr: null };
        this.#reconnectAttempts.delete(key);
        if (entry.qrTimer) clearTimeout(entry.qrTimer);
        entry.qrTimer = null;
        entry.qrIssuedAt = null;
        const phone = jid && jid.endsWith('@s.whatsapp.net') ? jid.slice(0, jid.indexOf('@')) : null;
        void Promise.all([persist(), this.#setStatus(tenantId, connectionId, 'LINKED_DEVICE_CONNECTED', jid, phone, socket.user?.name ?? null, null)])
          .catch(() => this.#markFailure(entry, 'AUTH_STATE_SAVE_FAILED'));
      }
      if (update.connection === 'close') {
        this.#removeSession(entry);
        entry.snapshot = { status: 'DEGRADED', qr: null };
        const code = (update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        const loggedOut = code === DisconnectReason.loggedOut;
        const status: Status = loggedOut ? 'REAUTH_REQUIRED' : 'DEGRADED';
        void entry.saveChain
          .catch(() => undefined)
          .then(() => this.#setStatus(tenantId, connectionId, status, null, null, null, loggedOut ? 'SESSION_LOGGED_OUT' : 'SESSION_DISCONNECTED'))
          .then(() => loggedOut ? this.#clearAuth(tenantId, connectionId) : undefined)
          .then(() => loggedOut ? undefined : this.#scheduleReconnect(tenantId, connectionId))
          .catch(() => this.#markFailure(entry, 'STATUS_SAVE_FAILED'));
      }
    });
    void persist().catch(() => this.#markFailure(entry, 'AUTH_STATE_SAVE_FAILED'));
    return entry.snapshot;
  }

  async qr(tenantId: string, connectionId: string): Promise<Snapshot> {
    await this.ensure(tenantId, connectionId);
    const entry = this.#sessions.get(sessionKey(tenantId, connectionId));
    if (entry?.snapshot.qr && entry.qrIssuedAt !== null && Date.now() - entry.qrIssuedAt > 60_000) {
      entry.snapshot = { status: 'LINKED_DEVICE_QR_PENDING', qr: null };
      if (entry.qrTimer) clearTimeout(entry.qrTimer);
      entry.qrTimer = null;
      entry.qrIssuedAt = null;
    }
    return entry?.snapshot ?? { status: 'DEGRADED', qr: null };
  }

  /** Force a fresh QR without allowing the previous socket or credentials to survive. */
  async refreshQr(tenantId: string, connectionId: string): Promise<Snapshot> {
    const key = sessionKey(tenantId, connectionId);
    const timer = this.#reconnectTimers.get(key);
    if (timer) { clearTimeout(timer); this.#reconnectTimers.delete(key); }
    const entry = this.#sessions.get(key);
    if (entry) {
      entry.stopped = true;
      this.#removeSession(entry);
      await entry.saveChain.catch(() => undefined);
      entry.socket.end(new Error('QR_REFRESH'));
    }
    this.#reconnectAttempts.delete(key);
    await this.#clearAuth(tenantId, connectionId);
    await this.#setStatus(tenantId, connectionId, 'LINKED_DEVICE_CONNECTING', null, null, null, null);
    return this.start(tenantId, connectionId, null);
  }

  async disconnect(tenantId: string, connectionId: string): Promise<void> {
    const key = sessionKey(tenantId, connectionId);
    const timer = this.#reconnectTimers.get(key);
    if (timer) { clearTimeout(timer); this.#reconnectTimers.delete(key); }
    this.#reconnectAttempts.delete(key);
    const entry = this.#sessions.get(key);
    if (entry) {
      entry.stopped = true;
      this.#removeSession(entry);
      await entry.saveChain.catch(() => undefined);
      await entry.socket.logout().catch(() => undefined);
    }
    await this.#clearAuth(tenantId, connectionId);
    await this.#setStatus(tenantId, connectionId, 'DISCONNECTED', null, null, null, null);
  }

  async closeAll(): Promise<void> {
    for (const timer of this.#reconnectTimers.values()) clearTimeout(timer);
    this.#reconnectTimers.clear();
    const entries = [...this.#sessions.values()];
    for (const entry of entries) {
      entry.stopped = true;
      this.#removeSession(entry);
    }
    await Promise.all(entries.map(async (entry) => {
      await entry.saveChain.catch(() => undefined);
      entry.socket.end(new Error('SERVER_SHUTDOWN'));
    }));
  }

  async #loadEnvelope(tenantId: string, connectionId: string): Promise<Envelope | null> {
    const row = (await withTenant(this.#pool, tenantId, (c) => c.query(
      `SELECT linked_device_auth_enc FROM whatsapp_connections
       WHERE id = $1 AND account_type = 'WHATSAPP_LINKED_DEVICE'`, [connectionId],
    ))).rows[0] as { linked_device_auth_enc: Envelope | null } | undefined;
    if (!row) throw new Error('LINKED_DEVICE_NOT_FOUND');
    return row.linked_device_auth_enc;
  }

  async #setStatus(tenantId: string, connectionId: string, status: Status, jid: string | null, phone: string | null, name: string | null, error: string | null): Promise<void> {
    await withTenant(this.#pool, tenantId, (c) => c.query(
      `UPDATE whatsapp_connections SET status = $2, linked_device_jid = $3,
         display_phone_number = $4, display_name = COALESCE($5, display_name),
         linked_device_connected_at = CASE WHEN $2 = 'LINKED_DEVICE_CONNECTED' THEN now() ELSE NULL END,
         last_error_code = $6, updated_at = now()
       WHERE id = $1 AND account_type = 'WHATSAPP_LINKED_DEVICE'`,
      [connectionId, status, jid, phone, name, error],
    )).then(() => undefined);
  }

  async #clearAuth(tenantId: string, connectionId: string): Promise<void> {
    await withTenant(this.#pool, tenantId, (c) => c.query(
      `UPDATE whatsapp_connections SET linked_device_auth_enc = NULL, linked_device_jid = NULL,
         linked_device_connected_at = NULL, display_phone_number = NULL, updated_at = now()
       WHERE id = $1 AND account_type = 'WHATSAPP_LINKED_DEVICE'`, [connectionId],
    )).then(() => undefined);
  }

  #removeSession(entry: Entry): void {
    if (entry.qrTimer) clearTimeout(entry.qrTimer);
    entry.qrTimer = null;
    entry.qrIssuedAt = null;
    entry.snapshot = { status: entry.snapshot.status, qr: null };
    if (this.#sessions.get(entry.key) === entry) this.#sessions.delete(entry.key);
  }

  #markFailure(entry: Entry, code: string): void {
    if (entry.stopped) return;
    entry.snapshot = { status: 'FAILED', qr: null };
    this.#removeSession(entry);
    void this.#setStatus(entry.tenantId, entry.connectionId, 'FAILED', null, null, null, code);
  }

  #scheduleReconnect(tenantId: string, connectionId: string): void {
    const key = sessionKey(tenantId, connectionId);
    if (this.#reconnectTimers.has(key) || this.#starting.has(key) || this.#sessions.has(key)) return;
    const attempt = (this.#reconnectAttempts.get(key) ?? 0) + 1;
    this.#reconnectAttempts.set(key, attempt);
    const delay = Math.min(60_000, 1_000 * 2 ** Math.min(attempt - 1, 6));
    const timer = setTimeout(() => {
      this.#reconnectTimers.delete(key);
      void this.start(tenantId, connectionId).catch(() => {
        void this.#setStatus(tenantId, connectionId, 'DEGRADED', null, null, null, 'RECONNECT_FAILED')
          .then(() => this.#scheduleReconnect(tenantId, connectionId));
      });
    }, delay);
    timer.unref();
    this.#reconnectTimers.set(key, timer);
  }
}
