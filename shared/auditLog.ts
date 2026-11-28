export type AuditActionType =
  | 'AI_DRAFT_GENERATED'
  | 'DOCUMENT_EDITED'
  | 'DOCUMENT_REGENERATED'
  | 'DOCUMENT_APPROVED_LOCKED'
  | 'PACKAGE_APPROVED_LOCKED'
  | 'DIAGNOSIS_STATUS_CHANGED'
  | 'WEIGHT_UPDATED_RECALCULATED'
  | 'WEIGHT_ESTIMATE_CONFIRMED'
  | 'DOSE_MANUALLY_OVERRIDDEN'
  | 'PRESCRIPTION_ITEM_STATUS_CHANGED'
  | 'ANTIBIOTIC_GATE_CONFIRMED'
  | 'VOICE_COMMAND_APPLIED'
  | 'STYLE_PROFILE_UPDATED'
  | 'EXPORT_GENERATED'
  | 'PII_FIREWALL_BLOCKED'
  | 'PROXY_FALLBACK_ACTIVATED';

export interface AuditLogEntry {
  readonly index: number;
  readonly id: string;
  readonly timestamp: string;
  readonly action: AuditActionType;
  readonly actor: string;
  readonly documentId?: string;
  readonly version?: number;
  readonly summary: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly previousHash: string;
  readonly hash: string;
}

function computeDeterministicHash(payload: string): string {
  // FNV-1a 64-bit benzeri deterministik çift 32-bit karma (tarayıcı + Node senkron uyumlu)
  let h1 = 0xdeadbeef ^ payload.length;
  let h2 = 0x41c6ce57 ^ payload.length;
  for (let i = 0; i < payload.length; i++) {
    const ch = payload.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (
    (h2 >>> 0).toString(16).padStart(8, '0') +
    (h1 >>> 0).toString(16).padStart(8, '0')
  );
}

/**
 * Silinemez, yalnızca eklenebilir (append-only) değişiklik kaydı servisi (Sprint 1–5).
 * Hiçbir silme veya güncelleme metodu yoktur; her girdi Object.freeze ile dondurulur
 * ve bir önceki kaydın özetine (hash chain) bağlanır.
 */
export interface ImmutableAuditLog {
  append(params: {
    action: AuditActionType;
    actor: string;
    documentId?: string;
    version?: number;
    summary: string;
    details?: Record<string, unknown>;
  }): AuditLogEntry;
  getEntries(): readonly AuditLogEntry[];
  verifyIntegrity(): boolean;
}

export function createAuditLog(): ImmutableAuditLog {
  const entries: AuditLogEntry[] = [];

  const api: ImmutableAuditLog = {
    append(params) {
      const index = entries.length;
      const previousHash = index === 0 ? 'GENESIS_00000000' : entries[index - 1].hash;
      const timestamp = new Date().toISOString();
      const frozenDetails = params.details ? Object.freeze({ ...params.details }) : undefined;
      const canonical = JSON.stringify({
        index,
        timestamp,
        action: params.action,
        actor: params.actor,
        documentId: params.documentId ?? null,
        version: params.version ?? null,
        summary: params.summary,
        details: frozenDetails ?? null,
        previousHash,
      });
      const hash = computeDeterministicHash(canonical);
      const entry: AuditLogEntry = Object.freeze({
        index,
        id: `AUD-${index + 1}-${hash.slice(0, 8)}`,
        timestamp,
        action: params.action,
        actor: params.actor,
        documentId: params.documentId,
        version: params.version,
        summary: params.summary,
        details: frozenDetails,
        previousHash,
        hash,
      });
      entries.push(entry);
      return entry;
    },

    getEntries() {
      return Object.freeze([...entries]);
    },

    verifyIntegrity() {
      for (let i = 0; i < entries.length; i++) {
        const expectedPrev = i === 0 ? 'GENESIS_00000000' : entries[i - 1].hash;
        if (entries[i].previousHash !== expectedPrev) {
          return false;
        }
      }
      return true;
    },
  };

  return Object.freeze(api);
}

export const globalAuditLog = createAuditLog();
