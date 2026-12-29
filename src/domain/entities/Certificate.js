import { CertificateStatus } from '../enums/LmsEnums.js';
import { BusinessRuleError, DataModeViolationError, ValidationError } from '../errors/DomainErrors.js';

/**
 * T13: Chứng chỉ Snapshot (CRU — Không xóa; khóa sửa toàn bộ trường *_snap, chỉ cho thu hồi REVOKED).
 */
export class Certificate {
  #id;
  #enrollmentId;
  #certCode;
  #studentNameSnap;
  #courseNameSnap;
  #scoresSnap;
  #issuedAt;
  #status;
  #revokeReason;
  #revokedAt;

  constructor({
    id,
    enrollmentId,
    certCode,
    studentNameSnap,
    courseNameSnap,
    scoresSnap,
    issuedAt = new Date().toISOString(),
    status = CertificateStatus.ISSUED,
    revokeReason = null,
    revokedAt = null,
  }) {
    if (!id) throw new ValidationError('Thiếu mã chứng chỉ.', 'id');
    if (!enrollmentId) throw new ValidationError('Chứng chỉ phải gắn với lượt ghi danh.', 'enrollmentId');
    if (typeof certCode !== 'string' || certCode.trim().length < 5) {
      throw new ValidationError('Mã xác thực chứng chỉ (cert_code) không hợp lệ.', 'certCode');
    }
    if (typeof studentNameSnap !== 'string' || !studentNameSnap.trim() || typeof courseNameSnap !== 'string' || !courseNameSnap.trim() || !scoresSnap) {
      throw new ValidationError('Thiếu dữ liệu Snapshot bắt buộc (*_snap).');
    }
    if (!Object.values(CertificateStatus).includes(status)) {
      throw new ValidationError('Trạng thái chứng chỉ không hợp lệ.', 'status');
    }
    if (status === CertificateStatus.REVOKED) {
      if (typeof revokeReason !== 'string' || revokeReason.trim().length < 5) {
        throw new ValidationError('Chứng chỉ ở trạng thái REVOKED bắt buộc có lý do thu hồi tối thiểu 5 ký tự.', 'revokeReason');
      }
      if (!revokedAt || typeof revokedAt !== 'string' || Number.isNaN(Date.parse(revokedAt))) {
        throw new ValidationError('Chứng chỉ ở trạng thái REVOKED bắt buộc có thời điểm thu hồi hợp lệ.', 'revokedAt');
      }
    }

    this.#id = id;
    this.#enrollmentId = enrollmentId;
    this.#certCode = certCode.trim().toUpperCase();
    this.#studentNameSnap = studentNameSnap.trim();
    this.#courseNameSnap = courseNameSnap.trim();
    this.#scoresSnap = Object.freeze({ ...scoresSnap });
    this.#issuedAt = issuedAt;
    this.#status = status;
    this.#revokeReason = typeof revokeReason === 'string' && revokeReason.trim() ? revokeReason.trim() : null;
    this.#revokedAt = revokedAt;
  }

  get id() { return this.#id; }
  get enrollmentId() { return this.#enrollmentId; }
  get certCode() { return this.#certCode; }
  get studentNameSnap() { return this.#studentNameSnap; }
  get courseNameSnap() { return this.#courseNameSnap; }
  get scoresSnap() { return this.#scoresSnap; }
  get issuedAt() { return this.#issuedAt; }
  get status() { return this.#status; }
  get revokeReason() { return this.#revokeReason; }
  get revokedAt() { return this.#revokedAt; }

  attemptModifySnapshot() {
    throw new DataModeViolationError('T13', 'Sửa trường *_snap');
  }

  revoke(reason, now = new Date().toISOString()) {
    if (this.#status === CertificateStatus.REVOKED) {
      throw new BusinessRuleError('Chứng chỉ này đã bị thu hồi trước đó.');
    }
    if (typeof reason !== 'string' || reason.trim().length < 5) {
      throw new ValidationError('Phải nhập lý do thu hồi chứng chỉ tối thiểu 5 ký tự.', 'revokeReason');
    }
    this.#status = CertificateStatus.REVOKED;
    this.#revokeReason = reason.trim();
    this.#revokedAt = now;
  }

  toDTO() {
    return {
      id: this.#id,
      enrollmentId: this.#enrollmentId,
      certCode: this.#certCode,
      studentNameSnap: this.#studentNameSnap,
      courseNameSnap: this.#courseNameSnap,
      scoresSnap: { ...this.#scoresSnap },
      issuedAt: this.#issuedAt,
      status: this.#status,
      revokeReason: this.#revokeReason,
      revokedAt: this.#revokedAt,
    };
  }
}
