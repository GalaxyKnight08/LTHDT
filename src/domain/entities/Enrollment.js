import { EnrollmentStatus } from '../enums/LmsEnums.js';
import { BusinessRuleError, ValidationError } from '../errors/DomainErrors.js';

/**
 * Thực thể T04 (enrollments) — Bảng liên kết n–n có thuộc tính giữa Lớp học (T03) & Học viên (T01).
 * Chế độ CRU (Không xóa, chỉ chuyển trạng thái STUDYING / COMPLETED / DROPPED).
 */
export class Enrollment {
  #id;
  #classId;
  #studentId;
  #enrolledAt;
  #status;
  #completedAt;
  #updatedAt;

  constructor({
    id,
    classId,
    studentId,
    enrolledAt = new Date().toISOString(),
    status = EnrollmentStatus.STUDYING,
    completedAt = null,
    updatedAt = new Date().toISOString(),
  }) {
    if (!id) throw new ValidationError('Thiếu mã ghi danh.', 'id');
    if (!classId) throw new ValidationError('Thiếu mã lớp học.', 'classId');
    if (!studentId) throw new ValidationError('Thiếu mã học viên.', 'studentId');
    if (!Object.values(EnrollmentStatus).includes(status)) {
      throw new ValidationError('Trạng thái ghi danh không hợp lệ.', 'status');
    }

    this.#id = id;
    this.#classId = classId;
    this.#studentId = studentId;
    this.#enrolledAt = enrolledAt;
    this.#status = status;
    this.#completedAt = completedAt;
    this.#updatedAt = updatedAt;
  }

  get id() { return this.#id; }
  get classId() { return this.#classId; }
  get studentId() { return this.#studentId; }
  get enrolledAt() { return this.#enrolledAt; }
  get status() { return this.#status; }
  get completedAt() { return this.#completedAt; }
  get updatedAt() { return this.#updatedAt; }

  transitionStatus(nextStatus, now = new Date().toISOString()) {
    if (!Object.values(EnrollmentStatus).includes(nextStatus)) {
      throw new ValidationError('Trạng thái ghi danh không hợp lệ.', 'status');
    }
    if (this.#status === EnrollmentStatus.COMPLETED && nextStatus !== EnrollmentStatus.COMPLETED) {
      throw new BusinessRuleError('Học viên đã hoàn thành khóa học không thể chuyển ngược sang Đang học hoặc Ngừng học.');
    }
    this.#status = nextStatus;
    this.#completedAt = nextStatus === EnrollmentStatus.COMPLETED ? (this.#completedAt || now) : null;
    this.#updatedAt = now;
  }

  toDTO() {
    return {
      id: this.#id,
      classId: this.#classId,
      studentId: this.#studentId,
      enrolledAt: this.#enrolledAt,
      status: this.#status,
      completedAt: this.#completedAt,
      updatedAt: this.#updatedAt,
    };
  }
}
