import { maskPii, sanitizePatientFormForModel } from '../shared/piiMasker';
import { PatientFormInput } from '../shared/types';

export interface OfflineEncounterQueueItem {
  id: string;
  createdAtIso: string;
  transcript: string;
  form?: PatientFormInput;
  status: 'pending' | 'synced';
}

const DB_NAME = 'PediScribeOfflineDB';
const STORE_NAME = 'encounter_queue';

/**
 * Dayanıklılık (Prompt 6) + KVKK Ham Ses Yasağı:
 * Yalnızca maskelenmiş metin dökümü yerelde (IndexedDB / bellek) saklanır;
 * ASLA ham ses (Blob / ArrayBuffer / audioBase64) yerel depolamaya yazılmaz!
 */
export class OfflineEncounterQueue {
  private memoryStore = new Map<string, OfflineEncounterQueueItem>();

  private hasIndexedDb(): boolean {
    return typeof indexedDB !== 'undefined';
  }

  private openDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async saveEncounterLocally(item: OfflineEncounterQueueItem): Promise<void> {
    const safeItem: OfflineEncounterQueueItem = {
      id: item.id,
      createdAtIso: item.createdAtIso,
      transcript: maskPii(item.transcript, item.form).maskedText,
      form: item.form
        ? (sanitizePatientFormForModel(item.form) as PatientFormInput)
        : undefined,
      status: item.status,
    };
    this.memoryStore.set(safeItem.id, safeItem);
    if (!this.hasIndexedDb()) return;
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(safeItem);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Bellek yedeği zaten güncel
    }
  }

  async listPendingItems(): Promise<OfflineEncounterQueueItem[]> {
    if (!this.hasIndexedDb()) {
      return Array.from(this.memoryStore.values()).filter(
        (i) => i.status === 'pending'
      );
    }
    try {
      const db = await this.openDb();
      const all = await new Promise<OfflineEncounterQueueItem[]>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve(req.result as OfflineEncounterQueueItem[]);
        req.onerror = () => reject(req.error);
      });
      return all.filter((i) => i.status === 'pending');
    } catch {
      return Array.from(this.memoryStore.values()).filter(
        (i) => i.status === 'pending'
      );
    }
  }

  async flushWhenOnline<R>(
    processor: (item: OfflineEncounterQueueItem) => Promise<R>
  ): Promise<R[]> {
    const pending = await this.listPendingItems();
    const results: R[] = [];
    for (const item of pending) {
      const res = await processor(item);
      const updated: OfflineEncounterQueueItem = { ...item, status: 'synced' };
      await this.saveEncounterLocally(updated);
      results.push(res);
    }
    return results;
  }
}

export const defaultOfflineQueue = new OfflineEncounterQueue();
