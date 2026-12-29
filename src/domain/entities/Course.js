import { CourseStatus } from '../enums/LmsEnums.js';
import { BusinessRuleError, ValidationError } from '../errors/DomainErrors.js';

/**
 * Thực thể T02 (courses) — Chế độ CRU (Không xóa, chỉ đổi status OPEN <-> ARCHIVED).
 */
export class Course {
  #id;
  #code;
  #name;
  #outputStandard;
  #minScore;
  #description;
  #status;
  #createdAt;

  constructor({
    id,
    code,
    name,
    outputStandard,
    minScore,
    description = null,
    status = CourseStatus.OPEN,
    createdAt = new Date().toISOString(),
  }) {
    if (!id) throw new ValidationError('Thiếu mã định danh khóa học.', 'id');
    if (typeof code !== 'string' || !/^[A-Z0-9_-]{3,24}$/i.test(code.trim())) {
      throw new ValidationError('Mã khóa học phải từ 3–24 ký tự (chữ, số, gạch ngang).', 'code');
    }
    if (typeof name !== 'string' || name.trim().length < 3) {
      throw new ValidationError('Tên khóa học phải có ít nhất 3 ký tự.', 'name');
    }
    if (typeof outputStandard !== 'string' || outputStandard.trim().length < 2) {
      throw new ValidationError('Chuẩn đầu ra không được để trống.', 'outputStandard');
    }
    Course.validateMinScore(minScore);
    if (!Object.values(CourseStatus).includes(status)) {
      throw new ValidationError('Trạng thái khóa học không hợp lệ.', 'status');
    }

    this.#id = id;
    this.#code = code.trim().toUpperCase();
    this.#name = name.trim();
    this.#outputStandard = outputStandard.trim();
    this.#minScore = Number(minScore);
    this.#description = typeof description === 'string' && description.trim() ? description.trim() : null;
    this.#status = status;
    this.#createdAt = createdAt;
  }

  static validateMinScore(score) {
    if (
      score === null ||
      score === undefined ||
      typeof score === 'boolean' ||
      (typeof score === 'string' && score.trim() === '')
    ) {
      throw new ValidationError('Điểm đạt tối thiểu (min_score) không được để trống.', 'minScore');
    }
    const n = Number(score);
    if (!Number.isFinite(n) || n < 0 || n > 10) {
      throw new ValidationError('Điểm đạt tối thiểu (min_score) phải nằm trong khoảng 0.0 – 10.0.', 'minScore');
    }
  }

  get id() { return this.#id; }
  get code() { return this.#code; }
  get name() { return this.#name; }
  get outputStandard() { return this.#outputStandard; }
  get minScore() { return this.#minScore; }
  get description() { return this.#description; }
  get status() { return this.#status; }
  get createdAt() { return this.#createdAt; }

  update({ name, outputStandard, minScore, description }) {
    if (this.#status === CourseStatus.ARCHIVED) {
      throw new BusinessRuleError('Không thể chỉnh sửa nội dung khóa học đã lưu trữ. Hãy mở lại trước.');
    }
    if (name !== undefined) {
      if (typeof name !== 'string' || name.trim().length < 3) {
        throw new ValidationError('Tên khóa học phải có ít nhất 3 ký tự.', 'name');
      }
      this.#name = name.trim();
    }
    if (outputStandard !== undefined) {
      if (typeof outputStandard !== 'string' || outputStandard.trim().length < 2) {
        throw new ValidationError('Chuẩn đầu ra không được để trống.', 'outputStandard');
      }
      this.#outputStandard = outputStandard.trim();
    }
    if (minScore !== undefined) {
      Course.validateMinScore(minScore);
      this.#minScore = Number(minScore);
    }
    if (description !== undefined) {
      this.#description = typeof description === 'string' && description.trim() ? description.trim() : null;
    }
  }

  setStatus(nextStatus) {
    if (!Object.values(CourseStatus).includes(nextStatus)) {
      throw new ValidationError('Trạng thái khóa học không hợp lệ.', 'status');
    }
    this.#status = nextStatus;
  }

  toDTO() {
    return {
      id: this.#id,
      code: this.#code,
      name: this.#name,
      outputStandard: this.#outputStandard,
      minScore: this.#minScore,
      description: this.#description,
      status: this.#status,
      createdAt: this.#createdAt,
    };
  }
}
