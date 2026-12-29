import { ClassStatus } from '../enums/LmsEnums.js';
import { BusinessRuleError, ValidationError } from '../errors/DomainErrors.js';

/**
 * Thực thể T03 (classes) — Chế độ CRU (Không xóa, chỉ đóng lớp CLOSED).
 */
export class LmsClass {
  #id;
  #courseId;
  #teacherId;
  #classCode;
  #className;
  #startDate;
  #endDate;
  #schedule;
  #status;
  #createdAt;

  constructor({
    id,
    courseId,
    teacherId,
    classCode,
    className,
    startDate,
    endDate,
    schedule = null,
    status = ClassStatus.ACTIVE,
    createdAt = new Date().toISOString(),
  }) {
    if (!id) throw new ValidationError('Thiếu mã định danh lớp học.', 'id');
    if (!courseId) throw new ValidationError('Lớp học phải gắn với một khóa học.', 'courseId');
    if (!teacherId) throw new ValidationError('Lớp học phải được phân công giảng viên.', 'teacherId');
    if (typeof classCode !== 'string' || classCode.trim().length < 3) {
      throw new ValidationError('Mã lớp không được nhỏ hơn 3 ký tự.', 'classCode');
    }
    if (typeof className !== 'string' || className.trim().length < 3) {
      throw new ValidationError('Tên lớp không được nhỏ hơn 3 ký tự.', 'className');
    }
    LmsClass.validateDates(startDate, endDate);
    if (!Object.values(ClassStatus).includes(status)) {
      throw new ValidationError('Trạng thái lớp học không hợp lệ.', 'status');
    }

    this.#id = id;
    this.#courseId = courseId;
    this.#teacherId = teacherId;
    this.#classCode = classCode.trim().toUpperCase();
    this.#className = className.trim();
    this.#startDate = startDate;
    this.#endDate = endDate;
    this.#schedule = typeof schedule === 'string' && schedule.trim() ? schedule.trim() : null;
    this.#status = status;
    this.#createdAt = createdAt;
  }

  static validateDates(startDate, endDate) {
    if (!startDate || !endDate) {
      throw new ValidationError('Ngày khai giảng và ngày bế giảng không được để trống.', 'startDate');
    }
    const startMs = Date.parse(startDate);
    const endMs = Date.parse(endDate);
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
      throw new ValidationError('Định dạng ngày khai giảng hoặc ngày kết thúc không hợp lệ.', 'startDate');
    }
    if (startMs > endMs) {
      throw new ValidationError('Ngày khai giảng phải trước hoặc bằng ngày kết thúc.', 'endDate');
    }
  }

  get id() { return this.#id; }
  get courseId() { return this.#courseId; }
  get teacherId() { return this.#teacherId; }
  get classCode() { return this.#classCode; }
  get className() { return this.#className; }
  get startDate() { return this.#startDate; }
  get endDate() { return this.#endDate; }
  get schedule() { return this.#schedule; }
  get status() { return this.#status; }
  get createdAt() { return this.#createdAt; }

  update({ teacherId, className, startDate, endDate, schedule }) {
    if (this.#status === ClassStatus.CLOSED) {
      throw new BusinessRuleError('Không thể chỉnh sửa lớp học đã đóng.');
    }
    if (teacherId !== undefined) {
      if (!teacherId) throw new ValidationError('Phải chọn giảng viên phụ trách.', 'teacherId');
      this.#teacherId = teacherId;
    }
    if (className !== undefined) {
      if (typeof className !== 'string' || className.trim().length < 3) {
        throw new ValidationError('Tên lớp không hợp lệ.', 'className');
      }
      this.#className = className.trim();
    }
    const nextStart = startDate ?? this.#startDate;
    const nextEnd = endDate ?? this.#endDate;
    LmsClass.validateDates(nextStart, nextEnd);
    this.#startDate = nextStart;
    this.#endDate = nextEnd;
    if (schedule !== undefined) {
      this.#schedule = typeof schedule === 'string' && schedule.trim() ? schedule.trim() : null;
    }
  }

  setStatus(nextStatus) {
    if (!Object.values(ClassStatus).includes(nextStatus)) {
      throw new ValidationError('Trạng thái lớp không hợp lệ.', 'status');
    }
    if (this.#status === ClassStatus.CLOSED && nextStatus === ClassStatus.UPCOMING) {
      throw new BusinessRuleError('Lớp đã đóng không thể chuyển ngược về Sắp khai giảng.');
    }
    this.#status = nextStatus;
  }

  toDTO() {
    return {
      id: this.#id,
      courseId: this.#courseId,
      teacherId: this.#teacherId,
      classCode: this.#classCode,
      className: this.#className,
      startDate: this.#startDate,
      endDate: this.#endDate,
      schedule: this.#schedule,
      status: this.#status,
      createdAt: this.#createdAt,
    };
  }
}
