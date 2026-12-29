import { BusinessRuleError, DataModeViolationError, NotFoundError, ValidationError } from '../../domain/errors/DomainErrors.js';
import { IAppendOnlyRepository, ICruRepository, ICrudRepository } from '../interfaces/IRepositories.js';

function assertEntityWithId(entity, tableName) {
  if (!entity || typeof entity !== 'object' || !entity.id) {
    throw new ValidationError(`Thực thể ghi vào bảng ${tableName} thiếu mã định danh (id).`, 'id');
  }
}

function assertUniqueId(table, id, tableName) {
  if (table.some((r) => r.id === id)) {
    throw new BusinessRuleError(`Bản ghi "${id}" đã tồn tại trong bảng ${tableName}.`, 'DUPLICATE_ID');
  }
}

const CERT_IMMUTABLE_KEYS = [
  'enrollment_id',
  'cert_code',
  'student_name_snap',
  'course_name_snap',
  'issued_at',
];

function assertCertificateSnapshotUnchanged(existingRow, nextRow, tableCode) {
  const fieldChanged = CERT_IMMUTABLE_KEYS.some((k) => existingRow[k] !== nextRow[k]);
  const scoresChanged = JSON.stringify(existingRow.scores_snap) !== JSON.stringify(nextRow.scores_snap);
  if (fieldChanged || scoresChanged) {
    throw new DataModeViolationError(tableCode, 'UPDATE_SNAPSHOT');
  }
}

/**
 * Repository dùng chung cho chế độ CRU – Không xóa (T01–T04, T07, T09, T11, T13).
 * Mọi đọc/ghi đều đi qua IDataStoreAdapter (GoF Adapter) để tách rời định dạng Supabase khỏi Domain.
 */
export class CruRepository extends ICruRepository {
  #tableName;
  #tableCode;
  #dataStore;
  #adapter;

  constructor(tableName, tableCode, dataStore, adapter) {
    super();
    this.#tableName = tableName;
    this.#tableCode = tableCode;
    this.#dataStore = dataStore;
    this.#adapter = adapter;
  }

  async findAll() {
    const rawRows = this.#dataStore.getTable(this.#tableName);
    return this.#adapter.adaptManyToDomain(this.#tableName, rawRows);
  }

  async findById(id) {
    const rawRow = this.#dataStore.getTable(this.#tableName).find((r) => r.id === id);
    return rawRow ? this.#adapter.adaptRowToDomain(this.#tableName, rawRow) : null;
  }

  async insert(entity) {
    assertEntityWithId(entity, this.#tableName);
    const table = this.#dataStore.getTable(this.#tableName);
    const raw = this.#adapter.adaptEntityToRaw(this.#tableName, entity);
    assertUniqueId(table, raw.id, this.#tableName);
    table.push(raw);
    this.#dataStore.save();
    return entity;
  }

  async update(entity) {
    assertEntityWithId(entity, this.#tableName);
    const table = this.#dataStore.getTable(this.#tableName);
    const idx = table.findIndex((r) => r.id === entity.id);
    if (idx === -1) throw new NotFoundError(this.#tableName, entity.id);
    const raw = this.#adapter.adaptEntityToRaw(this.#tableName, entity);
    if (this.#tableName === 'certificates') {
      assertCertificateSnapshotUnchanged(table[idx], raw, this.#tableCode);
    }
    table[idx] = raw;
    this.#dataStore.save();
    return entity;
  }

  async deleteById(_id) {
    throw new DataModeViolationError(this.#tableCode, 'DELETE');
  }
}

/**
 * Repository cho bảng CR – Chỉ ghi thêm (T10, T12). Cấm Update và Delete.
 */
export class AppendOnlyRepository extends IAppendOnlyRepository {
  #tableName;
  #tableCode;
  #dataStore;
  #adapter;

  constructor(tableName, tableCode, dataStore, adapter) {
    super();
    this.#tableName = tableName;
    this.#tableCode = tableCode;
    this.#dataStore = dataStore;
    this.#adapter = adapter;
  }

  async findAll() {
    const rawRows = this.#dataStore.getTable(this.#tableName);
    return this.#adapter.adaptManyToDomain(this.#tableName, rawRows);
  }

  async findById(id) {
    const rawRow = this.#dataStore.getTable(this.#tableName).find((r) => r.id === id);
    return rawRow ? this.#adapter.adaptRowToDomain(this.#tableName, rawRow) : null;
  }

  async append(entity) {
    assertEntityWithId(entity, this.#tableName);
    const table = this.#dataStore.getTable(this.#tableName);
    const raw = this.#adapter.adaptEntityToRaw(this.#tableName, entity);
    assertUniqueId(table, raw.id, this.#tableName);
    table.push(raw);
    this.#dataStore.save();
    return entity;
  }

  async update(_entity) {
    throw new DataModeViolationError(this.#tableCode, 'UPDATE');
  }

  async deleteById(_id) {
    throw new DataModeViolationError(this.#tableCode, 'DELETE');
  }
}

/**
 * Repository cho bảng CRUD (T05, T06, T08, T14).
 */
export class CrudRepository extends ICrudRepository {
  #tableName;
  #dataStore;
  #adapter;

  constructor(tableName, dataStore, adapter) {
    super();
    this.#tableName = tableName;
    this.#dataStore = dataStore;
    this.#adapter = adapter;
  }

  async findAll() {
    const rawRows = this.#dataStore.getTable(this.#tableName);
    return this.#adapter.adaptManyToDomain(this.#tableName, rawRows);
  }

  async findById(id) {
    const rawRow = this.#dataStore.getTable(this.#tableName).find((r) => r.id === id);
    return rawRow ? this.#adapter.adaptRowToDomain(this.#tableName, rawRow) : null;
  }

  async insert(entity) {
    assertEntityWithId(entity, this.#tableName);
    const table = this.#dataStore.getTable(this.#tableName);
    const raw = this.#adapter.adaptEntityToRaw(this.#tableName, entity);
    assertUniqueId(table, raw.id, this.#tableName);
    table.push(raw);
    this.#dataStore.save();
    return entity;
  }

  async update(entity) {
    assertEntityWithId(entity, this.#tableName);
    const table = this.#dataStore.getTable(this.#tableName);
    const idx = table.findIndex((r) => r.id === entity.id);
    if (idx === -1) throw new NotFoundError(this.#tableName, entity.id);
    table[idx] = this.#adapter.adaptEntityToRaw(this.#tableName, entity);
    this.#dataStore.save();
    return entity;
  }

  async deleteById(id) {
    const table = this.#dataStore.getTable(this.#tableName);
    const idx = table.findIndex((r) => r.id === id);
    if (idx === -1) throw new NotFoundError(this.#tableName, id);
    table.splice(idx, 1);
    this.#dataStore.save();
    return true;
  }
}

/**
 * Bộ tạo Repositories cho đủ 14 bảng T01–T14 tuân thủ chế độ dữ liệu 2–2–8–2.
 */
export function createRepositoryRegistry(dataStore, adapter) {
  return {
    users: new CruRepository('users', 'T01', dataStore, adapter),
    courses: new CruRepository('courses', 'T02', dataStore, adapter),
    classes: new CruRepository('classes', 'T03', dataStore, adapter),
    enrollments: new CruRepository('enrollments', 'T04', dataStore, adapter),
    lessons: new CrudRepository('lessons', dataStore, adapter),
    materials: new CrudRepository('materials', dataStore, adapter),
    lessonProgress: new CruRepository('lesson_progress', 'T07', dataStore, adapter),
    assessments: new CrudRepository('assessments', dataStore, adapter),
    submissions: new CruRepository('submissions', 'T09', dataStore, adapter),
    examViolationLogs: new AppendOnlyRepository('exam_violation_logs', 'T10', dataStore, adapter),
    assessmentResults: new CruRepository('assessment_results', 'T11', dataStore, adapter),
    resultDiscussions: new AppendOnlyRepository('result_discussions', 'T12', dataStore, adapter),
    certificates: new CruRepository('certificates', 'T13', dataStore, adapter),
    notifications: new CrudRepository('notifications', dataStore, adapter),
  };
}
