import { ValidationError } from '../errors/DomainErrors.js';

const VALID_MATERIAL_FILE_TYPES = new Set(['PDF', 'AUDIO', 'VIDEO', 'LINK']);

function assertPositiveInteger(value, field, message) {
  const n = Number(value);
  if (typeof value === 'boolean' || (typeof value === 'string' && value.trim() === '') || !Number.isInteger(n) || n < 1) {
    throw new ValidationError(message, field);
  }
  return n;
}

function assertNonNegativeFinite(value, field, message) {
  const n = Number(value);
  if (typeof value === 'boolean' || (typeof value === 'string' && value.trim() === '') || !Number.isFinite(n) || n < 0) {
    throw new ValidationError(message, field);
  }
  return n;
}

function normalizeSafeMaterialUrl(fileUrl) {
  if (typeof fileUrl !== 'string' || !fileUrl.trim()) {
    throw new ValidationError('Thiếu đường dẫn học liệu.', 'fileUrl');
  }
  const trimmed = fileUrl.trim();
  if (!/^(https?:\/\/|\/|\.\/|\.\.\/|data:audio\/|data:image\/)/i.test(trimmed)) {
    throw new ValidationError('Đường dẫn học liệu sử dụng giao thức không an toàn.', 'fileUrl');
  }
  return trimmed;
}

function normalizeMaterialFileType(fileType) {
  const normalized = fileType === undefined || fileType === null || fileType === '' ? 'PDF' : String(fileType).trim().toUpperCase();
  if (!VALID_MATERIAL_FILE_TYPES.has(normalized)) {
    throw new ValidationError(`Loại học liệu không hợp lệ: ${normalized}. Chỉ hỗ trợ PDF, AUDIO, VIDEO, LINK.`, 'fileType');
  }
  return normalized;
}

/** T05: Bài học (CRUD — chỉ xóa khi chưa có T07, xóa kèm T06) */
export class Lesson {
  #id;
  #classId;
  #createdBy;
  #title;
  #description;
  #orderIndex;
  #isPublished;
  #createdAt;
  #updatedAt;

  constructor({
    id,
    classId,
    createdBy,
    title,
    description = null,
    orderIndex = 1,
    isPublished = false,
    createdAt = new Date().toISOString(),
    updatedAt = new Date().toISOString(),
  }) {
    if (!id) throw new ValidationError('Thiếu mã bài học.', 'id');
    if (!classId) throw new ValidationError('Bài học phải thuộc về một lớp học.', 'classId');
    if (!createdBy) throw new ValidationError('Thiếu thông tin người tạo bài học.', 'createdBy');
    if (typeof title !== 'string' || title.trim().length < 2) {
      throw new ValidationError('Tên bài học không được để trống.', 'title');
    }
    const normalizedOrderIndex = assertPositiveInteger(orderIndex, 'orderIndex', 'Thứ tự bài học phải là số nguyên >= 1.');

    this.#id = id;
    this.#classId = classId;
    this.#createdBy = createdBy;
    this.#title = title.trim();
    this.#description = typeof description === 'string' && description.trim() ? description.trim() : null;
    this.#orderIndex = normalizedOrderIndex;
    this.#isPublished = Boolean(isPublished);
    this.#createdAt = createdAt;
    this.#updatedAt = updatedAt;
  }

  get id() { return this.#id; }
  get classId() { return this.#classId; }
  get createdBy() { return this.#createdBy; }
  get title() { return this.#title; }
  get description() { return this.#description; }
  get orderIndex() { return this.#orderIndex; }
  get isPublished() { return this.#isPublished; }
  get createdAt() { return this.#createdAt; }
  get updatedAt() { return this.#updatedAt; }

  update({ title, description, orderIndex, isPublished }, now = new Date().toISOString()) {
    if (title !== undefined) {
      if (typeof title !== 'string' || title.trim().length < 2) {
        throw new ValidationError('Tên bài học không được để trống.', 'title');
      }
      this.#title = title.trim();
    }
    if (description !== undefined) {
      this.#description = typeof description === 'string' && description.trim() ? description.trim() : null;
    }
    if (orderIndex !== undefined) {
      this.#orderIndex = assertPositiveInteger(orderIndex, 'orderIndex', 'Thứ tự bài học phải là số nguyên >= 1.');
    }
    if (isPublished !== undefined) {
      this.#isPublished = Boolean(isPublished);
    }
    this.#updatedAt = now;
  }

  toDTO() {
    return {
      id: this.#id,
      classId: this.#classId,
      createdBy: this.#createdBy,
      title: this.#title,
      description: this.#description,
      orderIndex: this.#orderIndex,
      isPublished: this.#isPublished,
      createdAt: this.#createdAt,
      updatedAt: this.#updatedAt,
    };
  }
}

/** T06: Học liệu số (CRUD — xóa tự do theo RLS) */
export class Material {
  #id;
  #lessonId;
  #createdBy;
  #title;
  #fileType;
  #fileUrl;
  #fileSize;
  #createdAt;
  #updatedAt;

  constructor({
    id,
    lessonId,
    createdBy,
    title,
    fileType,
    fileUrl,
    fileSize = 0,
    createdAt = new Date().toISOString(),
    updatedAt = new Date().toISOString(),
  }) {
    if (!id) throw new ValidationError('Thiếu mã học liệu.', 'id');
    if (!lessonId) throw new ValidationError('Học liệu phải gắn vào bài học.', 'lessonId');
    if (typeof title !== 'string' || title.trim().length < 2) {
      throw new ValidationError('Tên học liệu không được để trống.', 'title');
    }
    const normalizedUrl = normalizeSafeMaterialUrl(fileUrl);
    const normalizedSize = assertNonNegativeFinite(fileSize, 'fileSize', 'Kích thước tệp không hợp lệ.');
    const normalizedType = normalizeMaterialFileType(fileType);

    this.#id = id;
    this.#lessonId = lessonId;
    this.#createdBy = createdBy;
    this.#title = title.trim();
    this.#fileType = normalizedType;
    this.#fileUrl = normalizedUrl;
    this.#fileSize = normalizedSize;
    this.#createdAt = createdAt;
    this.#updatedAt = updatedAt;
  }

  get id() { return this.#id; }
  get lessonId() { return this.#lessonId; }
  get createdBy() { return this.#createdBy; }
  get title() { return this.#title; }
  get fileType() { return this.#fileType; }
  get fileUrl() { return this.#fileUrl; }
  get fileSize() { return this.#fileSize; }
  get createdAt() { return this.#createdAt; }
  get updatedAt() { return this.#updatedAt; }

  update({ title, fileType, fileUrl, fileSize }, now = new Date().toISOString()) {
    if (title !== undefined) {
      if (!title || title.trim().length < 2) {
        throw new ValidationError('Tên học liệu không được để trống.', 'title');
      }
      this.#title = title.trim();
    }
    if (fileType !== undefined) this.#fileType = normalizeMaterialFileType(fileType);
    if (fileUrl !== undefined) {
      this.#fileUrl = normalizeSafeMaterialUrl(fileUrl);
    }
    if (fileSize !== undefined) {
      this.#fileSize = assertNonNegativeFinite(fileSize, 'fileSize', 'Kích thước tệp không hợp lệ.');
    }
    this.#updatedAt = now;
  }

  toDTO() {
    return {
      id: this.#id,
      lessonId: this.#lessonId,
      createdBy: this.#createdBy,
      title: this.#title,
      fileType: this.#fileType,
      fileUrl: this.#fileUrl,
      fileSize: this.#fileSize,
      createdAt: this.#createdAt,
      updatedAt: this.#updatedAt,
    };
  }
}

/** T07: Tiến độ hoàn thành bài học (CRU — Không xóa) */
export class LessonProgress {
  #id;
  #enrollmentId;
  #lessonId;
  #isCompleted;
  #completedAt;
  #lastAccessedAt;
  #updatedAt;

  constructor({
    id,
    enrollmentId,
    lessonId,
    isCompleted = false,
    completedAt = null,
    lastAccessedAt = new Date().toISOString(),
    updatedAt = new Date().toISOString(),
  }) {
    if (!id) throw new ValidationError('Thiếu mã tiến độ.', 'id');
    if (!enrollmentId || !lessonId) {
      throw new ValidationError('Tiến độ phải gắn với bản ghi ghi danh và bài học.');
    }
    this.#id = id;
    this.#enrollmentId = enrollmentId;
    this.#lessonId = lessonId;
    this.#isCompleted = Boolean(isCompleted);
    this.#completedAt = completedAt;
    this.#lastAccessedAt = lastAccessedAt;
    this.#updatedAt = updatedAt;
  }

  get id() { return this.#id; }
  get enrollmentId() { return this.#enrollmentId; }
  get lessonId() { return this.#lessonId; }
  get isCompleted() { return this.#isCompleted; }
  get completedAt() { return this.#completedAt; }
  get lastAccessedAt() { return this.#lastAccessedAt; }
  get updatedAt() { return this.#updatedAt; }

  markAccessed(now = new Date().toISOString()) {
    this.#lastAccessedAt = now;
    this.#updatedAt = now;
  }

  markCompleted(now = new Date().toISOString()) {
    this.#isCompleted = true;
    this.#completedAt = this.#completedAt || now;
    this.#lastAccessedAt = now;
    this.#updatedAt = now;
  }

  toDTO() {
    return {
      id: this.#id,
      enrollmentId: this.#enrollmentId,
      lessonId: this.#lessonId,
      isCompleted: this.#isCompleted,
      completedAt: this.#completedAt,
      lastAccessedAt: this.#lastAccessedAt,
      updatedAt: this.#updatedAt,
    };
  }
}
