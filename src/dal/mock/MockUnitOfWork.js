import { AppError } from '../../domain/errors/DomainErrors.js';
import { IUnitOfWork } from '../interfaces/IRepositories.js';
import { createMockSupabaseSeed } from './mockSupabaseSeed.js';

const SYNC_CHANNEL_NAME = 'lexisedu_mock_db_sync_v2';

/**
 * Kho lưu trữ Mock mô phỏng dữ liệu JSON Supabase + hỗ trợ giao dịch ACID (Commit / Rollback)
 * và tự động đồng bộ trạng thái giữa các tab cùng trình duyệt qua localStorage + BroadcastChannel.
 */
export class MockDataStore {
  #storageKey;
  #storage;
  #state;
  #lastSerialized = null;
  #txDepth = 0;
  #dirtyWhileInTx = false;
  #channel = null;

  constructor({ storageKey = 'lexisedu_lms_mock_db_v2', storage = null, initialData = null } = {}) {
    this.#storageKey = storageKey;
    this.#storage = storage ?? (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null);
    if (typeof window !== 'undefined' && typeof globalThis.BroadcastChannel !== 'undefined' && this.#storage) {
      try {
        this.#channel = new globalThis.BroadcastChannel(SYNC_CHANNEL_NAME);
      } catch {
        this.#channel = null;
      }
    }
    this.#state = this.#loadInitialState(initialData);
  }

  #isValidStateObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  #loadInitialState(initialData) {
    if (initialData !== null && initialData !== undefined) {
      const cloned = structuredClone(initialData);
      if (!this.#isValidStateObject(cloned)) {
        throw new Error('initialData của MockDataStore phải là object bảng dữ liệu hợp lệ.');
      }
      this.#persist(cloned, { broadcast: false });
      return cloned;
    }
    if (this.#storage) {
      const cached = this.#storage.getItem(this.#storageKey);
      if (cached) {
        try {
          const parsed = JSON.parse(cached);
          if (this.#isValidStateObject(parsed)) {
            this.#lastSerialized = cached;
            return parsed;
          }
        } catch {
          // Bỏ qua cache hỏng hoặc sai cấu trúc và nạp lại seed chuẩn
        }
      }
    }
    const seed = createMockSupabaseSeed();
    this.#persist(seed, { broadcast: false });
    return seed;
  }

  #persist(stateToSave, { broadcast = true } = {}) {
    if (!this.#storage) return;
    const serialized = JSON.stringify(stateToSave);
    try {
      this.#storage.setItem(this.#storageKey, serialized);
    } catch (err) {
      throw new AppError(
        'Không thể lưu dữ liệu vào bộ nhớ trình duyệt (có thể đã đầy dung lượng lưu trữ).',
        'STORAGE_PERSIST_FAILED',
        { cause: err?.name || String(err) }
      );
    }
    this.#lastSerialized = serialized;
    if (broadcast && this.#channel) {
      try {
        this.#channel.postMessage({ key: this.#storageKey, ts: Date.now() });
      } catch {
        // Bỏ qua nếu kênh đã đóng
      }
    }
  }

  beginTransactionLock() {
    this.#txDepth += 1;
  }

  endTransactionLock() {
    this.#txDepth = Math.max(0, this.#txDepth - 1);
  }

  /** Đồng bộ lại RAM từ localStorage nếu một tab khác vừa ghi dữ liệu mới */
  syncFromStorage() {
    if (!this.#storage || this.#txDepth > 0) return false;
    const raw = this.#storage.getItem(this.#storageKey);
    if (!raw || raw === this.#lastSerialized) return false;
    try {
      const parsed = JSON.parse(raw);
      if (!this.#isValidStateObject(parsed)) return false;
      this.#state = parsed;
      this.#lastSerialized = raw;
      return true;
    } catch {
      return false;
    }
  }

  onExternalChange(callback) {
    const cleanups = [];
    if (typeof window !== 'undefined') {
      const storageHandler = (evt) => {
        if (evt.key === this.#storageKey && this.syncFromStorage()) {
          callback();
        }
      };
      window.addEventListener('storage', storageHandler);
      cleanups.push(() => window.removeEventListener('storage', storageHandler));
    }
    if (this.#channel) {
      const msgHandler = (evt) => {
        if (evt.data?.key === this.#storageKey && this.syncFromStorage()) {
          callback();
        }
      };
      this.#channel.addEventListener('message', msgHandler);
      cleanups.push(() => this.#channel.removeEventListener('message', msgHandler));
    }
    return () => cleanups.forEach((fn) => fn());
  }

  getTable(tableName) {
    this.syncFromStorage();
    if (!this.#state[tableName]) {
      this.#state[tableName] = [];
    }
    return this.#state[tableName];
  }

  createSnapshot() {
    this.syncFromStorage();
    return structuredClone(this.#state);
  }

  createSavepoint() {
    this.syncFromStorage();
    return {
      state: structuredClone(this.#state),
      dirty: this.#dirtyWhileInTx,
    };
  }

  restoreSavepoint(savepoint) {
    this.#state = structuredClone(savepoint.state);
    this.#dirtyWhileInTx = Boolean(savepoint.dirty);
  }

  restoreSnapshot(snapshot) {
    this.#state = structuredClone(snapshot);
    if (this.#txDepth > 0) {
      this.#dirtyWhileInTx = true;
      return;
    }
    this.#dirtyWhileInTx = false;
    this.#persist(this.#state);
  }

  commitTransaction() {
    if (this.#txDepth > 0 || !this.#dirtyWhileInTx) return;
    this.#persist(this.#state);
    this.#dirtyWhileInTx = false;
  }

  save() {
    if (this.#txDepth > 0) {
      this.#dirtyWhileInTx = true;
      return;
    }
    this.#persist(this.#state);
  }

  resetToSeed() {
    const seed = createMockSupabaseSeed();
    this.#state = seed;
    this.#dirtyWhileInTx = false;
    this.#persist(seed);
    return this.#state;
  }

  close() {
    if (this.#channel) {
      try {
        this.#channel.close();
      } catch {
        // Bỏ qua nếu kênh đã đóng
      }
      this.#channel = null;
    }
  }
}

/**
 * Unit of Work bất đồng bộ đảm bảo ACID Transaction (all-or-nothing + Isolation) trên MockDataStore:
 * - Hoãn ghi localStorage và phát BroadcastChannel cho tới khi transaction ngoài cùng commit.
 * - Hỗ trợ Savepoint riêng cho nested transaction để rollback cô lập khi lỗi bị bắt ở lớp ngoài.
 * - Khi chuyển sang Supabase, các luồng đa bảng tương ứng được đóng gói trong PostgreSQL RPC.
 */
export class MockUnitOfWork extends IUnitOfWork {
  #dataStore;
  #depth = 0;

  constructor(dataStore) {
    super();
    this.#dataStore = dataStore;
  }

  async runInTransaction(workFn) {
    const isOutermost = this.#depth === 0;
    const savepoint = this.#dataStore.createSavepoint();
    this.#depth += 1;
    this.#dataStore.beginTransactionLock();
    try {
      const result = await workFn();
      this.#depth -= 1;
      this.#dataStore.endTransactionLock();
      if (isOutermost) {
        this.#dataStore.commitTransaction();
      }
      return result;
    } catch (err) {
      this.#depth -= 1;
      this.#dataStore.endTransactionLock();
      this.#dataStore.restoreSavepoint(savepoint);
      throw err;
    }
  }
}
