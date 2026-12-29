import { Certificate } from '../domain/entities/Certificate.js';
import { CertificateStatus, EnrollmentStatus, UserRole } from '../domain/enums/LmsEnums.js';
import { AuthorizationError, BusinessRuleError, NotFoundError } from '../domain/errors/DomainErrors.js';

/**
 * BLL Service cho F1.4.6 (Xét cấp, Tra cứu Xác thực & Thu hồi Chứng chỉ Snapshot T13).
 * Tuân thủ quyết định nghiệp vụ:
 * - CHỈ DUY NHẤT Admin được xét cấp và thu hồi chứng chỉ.
 * - Điều kiện xét cấp căn cứ ĐIỂM KỲ THI CUỐI KỲ DUY NHẤT (isFinalExam = true) >= courses.min_score + hoàn thành bài học xuất bản.
 * - Dữ liệu *_snap bất biến sau khi cấp; chỉ đổi status -> REVOKED kèm lý do.
 */
export class CertificateService {
  #certificateRepo;
  #enrollmentRepo;
  #classRepo;
  #courseRepo;
  #lessonRepo;
  #progressRepo;
  #assessmentRepo;
  #submissionRepo;
  #resultRepo;
  #userRepo;
  #unitOfWork;
  #eventBus;
  #rpc;
  #idGenerator;
  #clock;

  constructor({
    certificateRepo,
    enrollmentRepo,
    classRepo,
    courseRepo,
    lessonRepo,
    progressRepo,
    assessmentRepo,
    submissionRepo,
    resultRepo,
    userRepo,
    unitOfWork,
    eventBus,
    rpc = null,
    idGenerator = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    clock = () => new Date(),
  }) {
    this.#certificateRepo = certificateRepo;
    this.#enrollmentRepo = enrollmentRepo;
    this.#classRepo = classRepo;
    this.#courseRepo = courseRepo;
    this.#lessonRepo = lessonRepo;
    this.#progressRepo = progressRepo;
    this.#assessmentRepo = assessmentRepo;
    this.#submissionRepo = submissionRepo;
    this.#resultRepo = resultRepo;
    this.#userRepo = userRepo;
    this.#unitOfWork = unitOfWork;
    this.#eventBus = eventBus;
    this.#rpc = rpc;
    this.#idGenerator = idGenerator;
    this.#clock = clock;
  }

  #assertAdmin(actor) {
    if (!actor || actor.role !== UserRole.ADMIN) {
      throw new AuthorizationError('Chỉ duy nhất Quản trị viên (Admin) mới có quyền xét cấp và thu hồi chứng chỉ.');
    }
  }

  async listCertificates(actor, { search = '', status = '' } = {}) {
    if (!actor) throw new AuthorizationError('Cần đăng nhập để xem chứng chỉ.');
    if (actor.role === UserRole.TEACHER) {
      throw new AuthorizationError('Chứng chỉ thuộc quyền xem của Học viên sở hữu và quản trị của Admin.');
    }
    const kw = search.trim().toLowerCase();
    const [enrollments, certificates] = await Promise.all([
      this.#enrollmentRepo.findAll(),
      this.#certificateRepo.findAll(),
    ]);
    const enrollmentsById = new Map(enrollments.map((e) => [e.id, e]));

    return certificates
      .filter((c) => {
        const enr = enrollmentsById.get(c.enrollmentId);
        if (actor.role === UserRole.STUDENT && enr?.studentId !== actor.id) return false;
        if (status && c.status !== status) return false;
        if (
          kw &&
          !c.certCode.toLowerCase().includes(kw) &&
          !c.studentNameSnap.toLowerCase().includes(kw) &&
          !c.courseNameSnap.toLowerCase().includes(kw)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => new Date(b.issuedAt) - new Date(a.issuedAt))
      .map((c) => c.toDTO());
  }

  async verifyByCertCode(actor, certCode) {
    if (!actor) throw new AuthorizationError('Cần đăng nhập để xác thực chứng chỉ.');
    const normalized = String(certCode || '').trim().toUpperCase();
    if (!normalized) return null;

    const cert = (await this.#certificateRepo.findAll()).find((c) => c.certCode === normalized);
    if (!cert) return null;

    const enr = await this.#enrollmentRepo.findById(cert.enrollmentId);
    if (actor.role !== UserRole.ADMIN && enr?.studentId !== actor.id) {
      throw new AuthorizationError('Bạn chỉ được phép tra cứu xác thực chứng chỉ của chính mình.');
    }
    return cert.toDTO();
  }

  async evaluateEnrollmentEligibility(enrollmentId) {
    const enr = await this.#enrollmentRepo.findById(enrollmentId);
    if (!enr) throw new NotFoundError('lượt ghi danh', enrollmentId);
    const cls = await this.#classRepo.findById(enr.classId);
    const course = cls ? await this.#courseRepo.findById(cls.courseId) : null;
    const student = await this.#userRepo.findById(enr.studentId);
    if (!cls || !course || !student) {
      return { enrollmentId, eligible: false, reason: 'Thiếu dữ liệu lớp, khóa học hoặc học viên.' };
    }
    if (enr.status === EnrollmentStatus.DROPPED) {
      return { enrollmentId, eligible: false, reason: 'Học viên đã ngừng theo học (DROPPED).' };
    }

    const [certs, lessons, progressList, assessments, submissions, results] = await Promise.all([
      this.#certificateRepo.findAll(),
      this.#lessonRepo.findAll(),
      this.#progressRepo.findAll(),
      this.#assessmentRepo.findAll(),
      this.#submissionRepo.findAll(),
      this.#resultRepo.findAll(),
    ]);

    const existingCert = certs.find((c) => c.enrollmentId === enr.id);
    if (existingCert) {
      return {
        enrollmentId,
        eligible: false,
        reason:
          existingCert.status === CertificateStatus.REVOKED
            ? `Lượt ghi danh đã từng cấp chứng chỉ ${existingCert.certCode} (đã thu hồi, khóa cấp lại).`
            : `Đã có chứng chỉ ${existingCert.certCode} còn hiệu lực.`,
      };
    }

    // Kiểm tra hoàn thành bài học xuất bản T05 -> T07
    const publishedLessons = lessons.filter((l) => l.classId === cls.id && l.isPublished);
    const progressRows = progressList.filter((p) => p.enrollmentId === enr.id && p.isCompleted);
    const completedIds = new Set(progressRows.map((p) => p.lessonId));
    const completedLessons = publishedLessons.filter((l) => completedIds.has(l.id)).length;
    const lessonPercent = publishedLessons.length === 0 ? 100 : Math.round((completedLessons / publishedLessons.length) * 100);

    // Kiểm tra điểm Kỳ thi cuối kỳ duy nhất (isFinalExam = true)
    const finalExam = assessments.find((a) => a.classId === cls.id && a.isFinalExam);
    if (!finalExam) {
      return {
        enrollmentId,
        studentName: student.fullName,
        classCode: cls.classCode,
        courseName: course.name,
        minScore: course.minScore,
        finalScore: null,
        lessonPercent,
        eligible: false,
        reason: 'Lớp học chưa thiết lập Kỳ thi cuối kỳ chính thức.',
      };
    }

    const sub = submissions.find((s) => s.assessmentId === finalExam.id && s.enrollmentId === enr.id);
    const result = sub ? results.find((r) => r.submissionId === sub.id) : null;
    const finalScore = result ? result.getAverageScore() : null;

    let reason = 'Đủ điều kiện cấp chứng chỉ.';
    let eligible = true;
    if (lessonPercent < 100) {
      eligible = false;
      reason = `Mới hoàn thành ${lessonPercent}% bài học (cần 100%).`;
    } else if (!result) {
      eligible = false;
      reason = `Chưa có điểm chấm Kỳ thi cuối kỳ "${finalExam.title}".`;
    } else if (finalScore < course.minScore) {
      eligible = false;
      reason = `Điểm cuối kỳ (${finalScore}) chưa đạt chuẩn đầu ra (${course.minScore}).`;
    }

    return {
      enrollmentId: enr.id,
      studentId: student.id,
      studentName: student.fullName,
      classCode: cls.classCode,
      courseName: course.name,
      outputStandard: course.outputStandard,
      minScore: course.minScore,
      finalExamTitle: finalExam.title,
      finalScore,
      scores: result
        ? {
            listening: result.listeningScore,
            speaking: result.speakingScore,
            reading: result.readingScore,
            writing: result.writingScore,
            overall: finalScore,
          }
        : null,
      lessonPercent,
      eligible,
      reason,
    };
  }

  async listIssuanceCandidates(actor) {
    this.#assertAdmin(actor);
    const enrollments = (await this.#enrollmentRepo.findAll()).filter((e) => e.status !== EnrollmentStatus.DROPPED);
    const checks = [];
    for (const e of enrollments) {
      const item = await this.evaluateEnrollmentEligibility(e.id);
      if (item.eligible) checks.push(item);
    }
    return checks;
  }

  async issueCertificate(actor, enrollmentId) {
    this.#assertAdmin(actor);
    const check = await this.evaluateEnrollmentEligibility(enrollmentId);
    if (!check.eligible) {
      throw new BusinessRuleError(`Không đủ điều kiện cấp chứng chỉ: ${check.reason}`);
    }

    const enr = await this.#enrollmentRepo.findById(enrollmentId);
    const cls = await this.#classRepo.findById(enr.classId);
    const now = this.#clock();
    const year = now.getUTCFullYear();
    const seq = String((await this.#certificateRepo.findAll()).length + 1).padStart(3, '0');
    const cleanCode = cls.classCode.replace(/[^A-Z0-9]/g, '').slice(0, 6);
    const certCode = `LEX-${year}-${cleanCode}-${seq}`;

    if (this.#rpc) {
      const issued = await this.#rpc.issueCertificate({ enrollmentId: enr.id, certCode });
      await this.#eventBus?.notify({
        type: 'CERTIFICATE_ISSUED',
        persistedByRpc: true,
        senderId: actor.id,
        recipientId: enr.studentId,
        classId: cls.id,
        certCode: issued.certCode,
        courseName: check.courseName,
      });
      return issued;
    }

    return this.#unitOfWork.runInTransaction(async () => {
      const cert = new Certificate({
        id: this.#idGenerator('cert'),
        enrollmentId: enr.id,
        certCode,
        studentNameSnap: check.studentName,
        courseNameSnap: check.courseName,
        scoresSnap: check.scores,
        issuedAt: now.toISOString(),
        status: CertificateStatus.ISSUED,
      });
      const savedCert = (await this.#certificateRepo.insert(cert)) ?? cert;

      enr.transitionStatus(EnrollmentStatus.COMPLETED, now.toISOString());
      await this.#enrollmentRepo.update(enr);

      await this.#eventBus?.notify({
        type: 'CERTIFICATE_ISSUED',
        senderId: actor.id,
        recipientId: enr.studentId,
        classId: cls.id,
        certCode: savedCert.certCode,
        courseName: check.courseName,
      });

      return savedCert.toDTO();
    });
  }

  async revokeCertificate(actor, certificateId, reason) {
    this.#assertAdmin(actor);
    if (this.#rpc) {
      const revoked = await this.#rpc.revokeCertificate({ certificateId, reason });
      await this.#eventBus?.notify({
        type: 'CERTIFICATE_REVOKED',
        persistedByRpc: true,
        senderId: actor.id,
        certCode: revoked.certCode,
        reason: revoked.revokeReason,
      });
      return revoked;
    }
    const cert = await this.#certificateRepo.findById(certificateId);
    if (!cert) throw new NotFoundError('chứng chỉ', certificateId);
    const enr = await this.#enrollmentRepo.findById(cert.enrollmentId);
    const now = this.#clock().toISOString();

    return this.#unitOfWork.runInTransaction(async () => {
      cert.revoke(reason, now);
      await this.#certificateRepo.update(cert);

      await this.#eventBus?.notify({
        type: 'CERTIFICATE_REVOKED',
        senderId: actor.id,
        recipientId: enr.studentId,
        classId: enr.classId,
        certCode: cert.certCode,
        reason: cert.revokeReason,
      });

      return cert.toDTO();
    });
  }
}
