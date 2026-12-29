import { Assessment, ExamViolationLog, Submission } from '../domain/entities/Assessment.js';
import { AssessmentResult, ResultDiscussion } from '../domain/entities/AssessmentResult.js';
import {
  AssessmentType,
  EnrollmentStatus,
  SubmissionStatus,
  UserRole,
  ViolationType,
} from '../domain/enums/LmsEnums.js';
import { AuthorizationError, BusinessRuleError, NotFoundError } from '../domain/errors/DomainErrors.js';

/**
 * BLL Service cho nhánh F1.4.1 – F1.4.5:
 * - Tạo/sửa/xóa có điều kiện Bài tập & Đề thi kèm Rubric (T08 + C* T14)
 * - Nộp & cập nhật bài tập thường xuyên (T09)
 * - Phòng thi toàn màn hình có giám sát vi phạm append-only (T09 + T10)
 * - Chấm điểm 4 kỹ năng Rubric tăng revision_count + C* (T11 + T14)
 * - Hỏi đáp 1–1 CR chỉ mở khi GRADED + C* (T12 + T14)
 */
export class AssessmentService {
  #assessmentRepo;
  #submissionRepo;
  #violationRepo;
  #resultRepo;
  #discussionRepo;
  #classRepo;
  #enrollmentRepo;
  #userRepo;
  #unitOfWork;
  #eventBus;
  #rpc;
  #idGenerator;
  #clock;
  #defaultMaxViolations;

  constructor({
    assessmentRepo,
    submissionRepo,
    violationRepo,
    resultRepo,
    discussionRepo,
    classRepo,
    enrollmentRepo,
    userRepo,
    unitOfWork,
    eventBus,
    rpc = null,
    idGenerator = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    clock = () => new Date(),
    defaultMaxViolations = 3,
  }) {
    this.#assessmentRepo = assessmentRepo;
    this.#submissionRepo = submissionRepo;
    this.#violationRepo = violationRepo;
    this.#resultRepo = resultRepo;
    this.#discussionRepo = discussionRepo;
    this.#classRepo = classRepo;
    this.#enrollmentRepo = enrollmentRepo;
    this.#userRepo = userRepo;
    this.#unitOfWork = unitOfWork;
    this.#eventBus = eventBus;
    this.#rpc = rpc;
    this.#idGenerator = idGenerator;
    this.#clock = clock;
    this.#defaultMaxViolations = defaultMaxViolations;
  }

  #assertTeacherOwnsClass(actor, cls) {
    if (!actor || actor.role !== UserRole.TEACHER || cls.teacherId !== actor.id) {
      throw new AuthorizationError('Chỉ Giảng viên phụ trách lớp này mới được thực hiện thao tác đánh giá.');
    }
  }

  async #assertSingleFinalExamPerClass(classId, isFinalExam, excludeAssessmentId = null) {
    if (!isFinalExam) return;
    const conflict = (await this.#assessmentRepo.findAll())
      .some((a) => a.classId === classId && a.isFinalExam && a.id !== excludeAssessmentId);
    if (conflict) {
      throw new BusinessRuleError(
        'Mỗi lớp học chỉ được thiết lập duy nhất 1 Kỳ thi cuối kỳ chính thức (dùng xét cấp chứng chỉ T13).'
      );
    }
  }

  // --- F1.4.1: Tạo lập, hiệu chỉnh, xóa có điều kiện T08 + C* ---
  async listAssessments(actor, { classId = '', type = '' } = {}) {
    if (!actor) throw new AuthorizationError('Cần đăng nhập để xem bài tập và đề kiểm tra.');
    const [classes, enrollments, submissions, assessments] = await Promise.all([
      this.#classRepo.findAll(),
      this.#enrollmentRepo.findAll(),
      this.#submissionRepo.findAll(),
      this.#assessmentRepo.findAll(),
    ]);
    const classesById = new Map(classes.map((c) => [c.id, c]));

    const allowedClassIds =
      actor.role === UserRole.STUDENT
        ? new Set(
            enrollments
              .filter((e) => e.studentId === actor.id && e.status !== EnrollmentStatus.DROPPED)
              .map((e) => e.classId)
          )
        : null;

    return assessments
      .filter((a) => {
        const cls = classesById.get(a.classId);
        if (!cls) return false;
        if (actor.role === UserRole.TEACHER && cls.teacherId !== actor.id) return false;
        if (allowedClassIds && !allowedClassIds.has(a.classId)) return false;
        if (classId && a.classId !== classId) return false;
        if (type && a.type !== type) return false;
        return true;
      })
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map((a) => {
        const cls = classesById.get(a.classId);
        const subs = submissions.filter((s) => s.assessmentId === a.id);
        return {
          ...a.toDTO(),
          classCode: cls?.classCode ?? '',
          className: cls?.className ?? '',
          submissionCount: subs.length,
          canDelete: subs.length === 0,
        };
      });
  }

  async createAssessment(actor, payload) {
    const cls = await this.#classRepo.findById(payload.classId);
    if (!cls) throw new NotFoundError('lớp học', payload.classId);
    this.#assertTeacherOwnsClass(actor, cls);
    await this.#assertSingleFinalExamPerClass(cls.id, Boolean(payload.isFinalExam));

    return this.#unitOfWork.runInTransaction(async () => {
      const assessment = new Assessment({
        id: this.#idGenerator('asm'),
        classId: cls.id,
        createdBy: actor.id,
        title: payload.title,
        description: payload.description,
        attachmentUrl: payload.attachmentUrl ?? null,
        type: payload.type,
        rubricJson: payload.rubricJson,
        durationMin: payload.durationMin,
        dueAt: payload.dueAt,
        isProctored: Boolean(payload.isProctored),
        isFinalExam: Boolean(payload.isFinalExam),
        maxViolations: payload.maxViolations ?? this.#defaultMaxViolations,
        createdAt: this.#clock().toISOString(),
      });
      const saved = await this.#assessmentRepo.insert(assessment);

      const recipients = (await this.#enrollmentRepo.findAll())
        .filter((e) => e.classId === cls.id && e.status !== EnrollmentStatus.DROPPED)
        .map((e) => e.studentId);

      if (recipients.length > 0) {
        await this.#eventBus?.notify({
          type: 'ASSESSMENT_PUBLISHED',
          senderId: actor.id,
          recipientIds: recipients,
          classId: cls.id,
          assessmentTitle: assessment.title,
          dueAtDisplay: assessment.dueAt.slice(0, 10),
        });
      }

      return (saved ?? assessment).toDTO();
    });
  }

  async updateAssessment(actor, assessmentId, payload) {
    const assessment = await this.#assessmentRepo.findById(assessmentId);
    if (!assessment) throw new NotFoundError('bài tập / đề kiểm tra', assessmentId);
    const cls = await this.#classRepo.findById(assessment.classId);
    this.#assertTeacherOwnsClass(actor, cls);
    await this.#assertSingleFinalExamPerClass(assessment.classId, Boolean(payload.isFinalExam), assessment.id);

    assessment.update(payload);
    await this.#assessmentRepo.update(assessment);
    return assessment.toDTO();
  }

  async deleteAssessment(actor, assessmentId) {
    const assessment = await this.#assessmentRepo.findById(assessmentId);
    if (!assessment) throw new NotFoundError('bài tập / đề kiểm tra', assessmentId);
    const cls = await this.#classRepo.findById(assessment.classId);
    this.#assertTeacherOwnsClass(actor, cls);

    const hasSubmissions = (await this.#submissionRepo.findAll()).some((s) => s.assessmentId === assessmentId);
    if (hasSubmissions) {
      throw new BusinessRuleError(
        'Đề kiểm tra / bài tập đã có bài nộp (T09) nên không thể xóa theo quy tắc 2-2-8-2.'
      );
    }
    await this.#assessmentRepo.deleteById(assessmentId);
    return true;
  }

  // --- F1.4.2: Bài tập thường xuyên (T09 CRU) ---
  async listStudentAssessments(actor, { type = '' } = {}) {
    if (!actor || actor.role !== UserRole.STUDENT) {
      throw new AuthorizationError('Chức năng này dành cho Học viên.');
    }
    const [allEnrollments, classes, submissions, results, logs, assessments] = await Promise.all([
      this.#enrollmentRepo.findAll(),
      this.#classRepo.findAll(),
      this.#submissionRepo.findAll(),
      this.#resultRepo.findAll(),
      this.#violationRepo.findAll(),
      this.#assessmentRepo.findAll(),
    ]);
    const enrollments = allEnrollments.filter((e) => e.studentId === actor.id && e.status !== EnrollmentStatus.DROPPED);
    const enrollmentByClass = new Map(enrollments.map((e) => [e.classId, e]));
    const classesById = new Map(classes.map((c) => [c.id, c]));

    return assessments
      .filter((a) => enrollmentByClass.has(a.classId) && (!type || a.type === type))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map((a) => {
        const enr = enrollmentByClass.get(a.classId);
        const cls = classesById.get(a.classId);
        const sub = submissions.find((s) => s.assessmentId === a.id && s.enrollmentId === enr.id) || null;
        const res = sub ? results.find((r) => r.submissionId === sub.id) || null : null;
        const viols = sub ? logs.filter((v) => v.submissionId === sub.id) : [];
        return {
          assessment: a.toDTO(),
          classCode: cls?.classCode ?? '',
          className: cls?.className ?? '',
          enrollmentId: enr.id,
          submission: sub ? sub.toDTO() : null,
          result: res ? res.toDTO() : null,
          violationCount: viols.length,
        };
      });
  }

  async saveHomeworkDraft(actor, { assessmentId, content, fileUrl = null }) {
    const { assessment, enrollment, existing } = await this.#resolveStudentSubmissionContext(
      actor,
      assessmentId,
      AssessmentType.HOMEWORK
    );
    this.#assertWithinDueDate(assessment);
    const now = this.#clock().toISOString();
    if (existing) {
      existing.saveDraft({ content, fileUrl });
      await this.#submissionRepo.update(existing);
      return existing.toDTO();
    }
    const draft = new Submission({
      id: this.#idGenerator('sub'),
      assessmentId: assessment.id,
      enrollmentId: enrollment.id,
      content,
      fileUrl,
      startedAt: now,
      status: SubmissionStatus.IN_PROGRESS,
    });
    const saved = await this.#submissionRepo.insert(draft);
    return (saved ?? draft).toDTO();
  }

  async submitHomework(actor, { assessmentId, content, fileUrl = null }) {
    const { assessment, enrollment, existing } = await this.#resolveStudentSubmissionContext(
      actor,
      assessmentId,
      AssessmentType.HOMEWORK
    );
    this.#assertWithinDueDate(assessment);
    const now = this.#clock().toISOString();
    if (existing) {
      existing.submit({ content, fileUrl, autoSubmit: false }, now);
      await this.#submissionRepo.update(existing);
      return existing.toDTO();
    }
    const sub = new Submission({
      id: this.#idGenerator('sub'),
      assessmentId: assessment.id,
      enrollmentId: enrollment.id,
      startedAt: now,
      status: SubmissionStatus.IN_PROGRESS,
    });
    sub.submit({ content, fileUrl, autoSubmit: false }, now);
    const saved = await this.#submissionRepo.insert(sub);
    return (saved ?? sub).toDTO();
  }

  // --- F1.4.3: Phòng thi trực tuyến toàn màn hình & giám sát T10 (CR) ---
  async startExamSession(actor, assessmentId) {
    const { assessment, enrollment, existing } = await this.#resolveStudentSubmissionContext(
      actor,
      assessmentId,
      AssessmentType.QUIZ_EXAM
    );
    let submission = existing;
    if (!submission) {
      this.#assertWithinDueDate(assessment);
      submission = new Submission({
        id: this.#idGenerator('sub'),
        assessmentId: assessment.id,
        enrollmentId: enrollment.id,
        startedAt: this.#clock().toISOString(),
        status: SubmissionStatus.IN_PROGRESS,
      });
      submission = (await this.#submissionRepo.insert(submission)) ?? submission;
    }

    const logs = (await this.#violationRepo.findAll())
      .filter((v) => v.submissionId === submission.id)
      .sort((a, b) => new Date(a.occurredAt) - new Date(b.occurredAt))
      .map((v) => v.toDTO());

    return {
      assessment: assessment.toDTO(),
      submission: submission.toDTO(),
      logs,
      violationCount: logs.length,
    };
  }

  async autosaveExamProgress(actor, { submissionId, content, fileUrl }) {
    const { submission } = await this.#assertStudentOwnsSubmission(actor, submissionId);
    submission.saveDraft({ content, fileUrl });
    await this.#submissionRepo.update(submission);
    return submission.toDTO();
  }

  async recordExamViolation(actor, { submissionId, violationType = ViolationType.TAB_SWITCH, detail = null }) {
    if (this.#rpc) {
      return this.#rpc.recordExamViolation({ submissionId, violationType, detail });
    }
    const { assessment, submission } = await this.#assertStudentOwnsSubmission(actor, submissionId);
    if (submission.status !== SubmissionStatus.IN_PROGRESS) {
      return {
        log: null,
        violationCount: (await this.#violationRepo.findAll()).filter((v) => v.submissionId === submissionId).length,
        maxViolations: assessment.maxViolations,
        autoSubmitted: true,
        submission: submission.toDTO(),
      };
    }

    const now = this.#clock().toISOString();
    return this.#unitOfWork.runInTransaction(async () => {
      const log = new ExamViolationLog({
        id: this.#idGenerator('vio'),
        submissionId,
        violationType,
        detail: detail || 'Thí sinh chuyển ra khỏi tab hoặc thoát toàn màn hình.',
        occurredAt: now,
      });
      const savedLog = (await this.#violationRepo.append(log)) ?? log;

      const totalCount = (await this.#violationRepo.findAll()).filter((v) => v.submissionId === submissionId).length;
      let autoSubmitted = false;
      if (totalCount >= assessment.maxViolations) {
        submission.submit({ autoSubmit: true }, now);
        await this.#submissionRepo.update(submission);
        autoSubmitted = true;
      }

      return {
        log: savedLog.toDTO(),
        violationCount: totalCount,
        maxViolations: assessment.maxViolations,
        autoSubmitted,
        submission: submission.toDTO(),
      };
    });
  }

  async submitExamSession(actor, { submissionId, content, fileUrl, autoSubmit = false }) {
    if (this.#rpc && autoSubmit) {
      return this.#rpc.autoSubmitExam({ submissionId, content, fileUrl });
    }
    const { assessment, submission } = await this.#assertStudentOwnsSubmission(actor, submissionId);
    if (!autoSubmit) {
      this.#assertWithinDueDate(assessment);
    }
    submission.submit({ content, fileUrl, autoSubmit }, this.#clock().toISOString());
    await this.#submissionRepo.update(submission);
    return submission.toDTO();
  }

  // --- F1.4.4: Chấm điểm 4 kỹ năng Rubric (T11 CRU + revision_count + C*) ---
  async listSubmissionsForGrading(actor, { classId = '', assessmentId = '' } = {}) {
    if (!actor) throw new AuthorizationError('Cần đăng nhập để xem bài nộp và kết quả.');
    const [assessments, classes, enrollments, users, results, allLogs, submissions] = await Promise.all([
      this.#assessmentRepo.findAll(),
      this.#classRepo.findAll(),
      this.#enrollmentRepo.findAll(),
      this.#userRepo.findAll(),
      this.#resultRepo.findAll(),
      this.#violationRepo.findAll(),
      this.#submissionRepo.findAll(),
    ]);
    const assessmentsById = new Map(assessments.map((a) => [a.id, a]));
    const classesById = new Map(classes.map((c) => [c.id, c]));
    const enrollmentsById = new Map(enrollments.map((e) => [e.id, e]));
    const usersById = new Map(users.map((u) => [u.id, u]));
    const resultsBySub = new Map(results.map((r) => [r.submissionId, r]));

    return submissions
      .filter((sub) => {
        if (sub.status === SubmissionStatus.IN_PROGRESS && actor.role === UserRole.TEACHER) {
          return false;
        }
        const asm = assessmentsById.get(sub.assessmentId);
        const cls = asm ? classesById.get(asm.classId) : null;
        const enr = enrollmentsById.get(sub.enrollmentId);
        if (!asm || !cls || !enr) return false;

        if (actor.role === UserRole.TEACHER && cls.teacherId !== actor.id) return false;
        if (actor.role === UserRole.STUDENT && enr.studentId !== actor.id) return false;
        if (classId && cls.id !== classId) return false;
        if (assessmentId && asm.id !== assessmentId) return false;
        return true;
      })
      .sort((a, b) => new Date(b.submittedAt || b.startedAt) - new Date(a.submittedAt || a.startedAt))
      .map((sub) => {
        const asm = assessmentsById.get(sub.assessmentId);
        const cls = classesById.get(asm.classId);
        const enr = enrollmentsById.get(sub.enrollmentId);
        const stu = usersById.get(enr.studentId);
        const res = resultsBySub.get(sub.id) || null;
        const logs = allLogs.filter((v) => v.submissionId === sub.id).map((v) => v.toDTO());

        return {
          submission: sub.toDTO(),
          assessment: asm.toDTO(),
          classCode: cls.classCode,
          className: cls.className,
          studentId: enr.studentId,
          studentName: stu?.fullName ?? 'Không rõ',
          studentPhone: stu?.phone ?? '',
          studentEmail: stu?.email ?? '',
          violationLogs: logs,
          violationCount: logs.length,
          result: res ? res.toDTO() : null,
        };
      });
  }

  async gradeSubmission(
    actor,
    { submissionId, listeningScore, speakingScore, readingScore, writingScore, feedback }
  ) {
    if (this.#rpc) {
      const savedResult = await this.#rpc.gradeSubmission({
        submissionId,
        listeningScore,
        speakingScore,
        readingScore,
        writingScore,
        feedback,
      });
      await this.#eventBus?.notify({
        type: 'RESULT_GRADED',
        persistedByRpc: true,
        senderId: actor?.id ?? null,
        averageScore: savedResult.averageScore,
        revisionCount: savedResult.revisionCount,
      });
      return savedResult;
    }
    const submission = await this.#submissionRepo.findById(submissionId);
    if (!submission) throw new NotFoundError('bài nộp', submissionId);
    const assessment = await this.#assessmentRepo.findById(submission.assessmentId);
    const cls = await this.#classRepo.findById(assessment.classId);
    this.#assertTeacherOwnsClass(actor, cls);

    if (submission.status === SubmissionStatus.IN_PROGRESS) {
      throw new BusinessRuleError('Chưa thể chấm điểm khi học viên vẫn đang làm bài (IN_PROGRESS).');
    }

    const enrollment = await this.#enrollmentRepo.findById(submission.enrollmentId);
    const now = this.#clock().toISOString();

    return this.#unitOfWork.runInTransaction(async () => {
      const existingResult = (await this.#resultRepo.findAll()).find((r) => r.submissionId === submissionId);
      let savedResult;

      if (existingResult) {
        existingResult.reviseScores(
          { listeningScore, speakingScore, readingScore, writingScore, feedback },
          now
        );
        await this.#resultRepo.update(existingResult);
        savedResult = existingResult;
      } else {
        savedResult = new AssessmentResult({
          id: this.#idGenerator('res'),
          submissionId,
          gradedBy: actor.id,
          listeningScore,
          speakingScore,
          readingScore,
          writingScore,
          feedback,
          revisionCount: 0,
          gradedAt: now,
          updatedAt: now,
        });
        savedResult = (await this.#resultRepo.insert(savedResult)) ?? savedResult;
      }

      if (submission.status !== SubmissionStatus.GRADED) {
        submission.markGraded();
        await this.#submissionRepo.update(submission);
      }

      await this.#eventBus?.notify({
        type: 'RESULT_GRADED',
        senderId: actor.id,
        recipientId: enrollment.studentId,
        classId: cls.id,
        assessmentTitle: assessment.title,
        averageScore: savedResult.getAverageScore(),
        revisionCount: savedResult.revisionCount,
      });

      return savedResult.toDTO();
    });
  }

  // --- F1.4.5: Giải đáp thắc mắc 1–1 sau trả kết quả (T12 CR chỉ ghi thêm khi GRADED + C*) ---
  async listDiscussionThreads(actor) {
    if (!actor || actor.role === UserRole.ADMIN) {
      if (!actor) throw new AuthorizationError('Cần đăng nhập để xem luồng giải đáp.');
    }
    const [submissions, assessments, classes, enrollments, users, allMessages, results] = await Promise.all([
      this.#submissionRepo.findAll(),
      this.#assessmentRepo.findAll(),
      this.#classRepo.findAll(),
      this.#enrollmentRepo.findAll(),
      this.#userRepo.findAll(),
      this.#discussionRepo.findAll(),
      this.#resultRepo.findAll(),
    ]);
    const submissionsById = new Map(submissions.map((s) => [s.id, s]));
    const assessmentsById = new Map(assessments.map((a) => [a.id, a]));
    const classesById = new Map(classes.map((c) => [c.id, c]));
    const enrollmentsById = new Map(enrollments.map((e) => [e.id, e]));
    const usersById = new Map(users.map((u) => [u.id, u]));

    return results
      .filter((res) => {
        const sub = submissionsById.get(res.submissionId);
        if (!sub || sub.status !== SubmissionStatus.GRADED) return false;
        const asm = assessmentsById.get(sub.assessmentId);
        const cls = asm ? classesById.get(asm.classId) : null;
        const enr = enrollmentsById.get(sub.enrollmentId);
        if (!cls || !enr) return false;

        if (actor.role === UserRole.TEACHER) return cls.teacherId === actor.id;
        if (actor.role === UserRole.STUDENT) return enr.studentId === actor.id;
        return true; // Admin đọc giám sát
      })
      .map((res) => {
        const sub = submissionsById.get(res.submissionId);
        const asm = assessmentsById.get(sub.assessmentId);
        const cls = classesById.get(asm.classId);
        const enr = enrollmentsById.get(sub.enrollmentId);
        const student = usersById.get(enr.studentId);
        const teacher = usersById.get(cls.teacherId);
        const messages = allMessages
          .filter((m) => m.resultId === res.id)
          .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
          .map((m) => {
            const sender = usersById.get(m.senderId);
            return {
              ...m.toDTO(),
              senderName: sender?.fullName ?? 'Người dùng',
              senderRole: sender?.role ?? UserRole.STUDENT,
            };
          });

        return {
          result: res.toDTO(),
          classId: cls.id,
          studentId: enr.studentId,
          assessmentTitle: asm.title,
          classCode: cls.classCode,
          studentName: student?.fullName ?? 'Học viên',
          studentPhone: student?.phone ?? '',
          studentEmail: student?.email ?? '',
          teacherName: teacher?.fullName ?? 'Giảng viên',
          lastMessageAt: messages[messages.length - 1]?.createdAt || res.updatedAt,
          messages,
        };
      })
      .sort((a, b) => new Date(b.lastMessageAt) - new Date(a.lastMessageAt));
  }

  async findDiscussionResultIdForNotification(actor, notification) {
    if (!actor || !notification) return null;
    const threads = await this.listDiscussionThreads(actor);
    if (threads.length === 0) return null;

    const titleLower = String(notification.title || '').toLowerCase();
    const exactMatch = threads.find(
      (t) =>
        (!notification.classId || t.classId === notification.classId) &&
        (!notification.recipientId ||
          t.studentId === notification.recipientId ||
          t.studentId === actor.id) &&
        titleLower.includes(t.assessmentTitle.toLowerCase())
    );
    if (exactMatch) return exactMatch.result.id;

    const classMatch = threads.find(
      (t) =>
        (!notification.classId || t.classId === notification.classId) &&
        (!notification.recipientId || t.studentId === notification.recipientId)
    );
    return classMatch?.result.id || threads[0].result.id;
  }

  async postDiscussionMessage(actor, { resultId, content }) {
    const result = await this.#resultRepo.findById(resultId);
    if (!result) throw new NotFoundError('kết quả chấm', resultId);
    const submission = await this.#submissionRepo.findById(result.submissionId);
    const assessment = await this.#assessmentRepo.findById(submission.assessmentId);
    const cls = await this.#classRepo.findById(assessment.classId);
    const enrollment = await this.#enrollmentRepo.findById(submission.enrollmentId);

    const isStudentOwner = actor?.role === UserRole.STUDENT && enrollment.studentId === actor.id;
    const isTeacherOwner = actor?.role === UserRole.TEACHER && cls.teacherId === actor.id;
    if (!isStudentOwner && !isTeacherOwner) {
      throw new AuthorizationError('Chỉ Học viên sở hữu bài và Giảng viên phụ trách lớp mới được trao đổi 1-1.');
    }

    const msg = new ResultDiscussion({
      id: this.#idGenerator('dis'),
      resultId,
      senderId: actor.id,
      content,
      createdAt: this.#clock().toISOString(),
      submissionStatus: submission.status,
    });

    return this.#unitOfWork.runInTransaction(async () => {
      const savedMsg = (await this.#discussionRepo.append(msg)) ?? msg;
      const recipientId = isStudentOwner ? cls.teacherId : enrollment.studentId;
      const rawContent = savedMsg.content;
      const preview = rawContent.length > 80 ? `${rawContent.slice(0, 80)}…` : rawContent;
      await this.#eventBus?.notify({
        type: 'DISCUSSION_REPLIED',
        senderId: actor.id,
        senderName: actor.fullName,
        recipientId,
        classId: cls.id,
        assessmentTitle: assessment.title,
        preview,
      });
      return savedMsg.toDTO();
    });
  }

  async #resolveStudentSubmissionContext(actor, assessmentId, requiredType) {
    if (!actor || actor.role !== UserRole.STUDENT) {
      throw new AuthorizationError('Chỉ Học viên mới được làm và nộp bài.');
    }
    const assessment = await this.#assessmentRepo.findById(assessmentId);
    if (!assessment) throw new NotFoundError('bài tập / đề kiểm tra', assessmentId);
    if (requiredType && assessment.type !== requiredType) {
      throw new BusinessRuleError('Loại bài đánh giá không khớp thao tác này.');
    }
    const enrollment = (await this.#enrollmentRepo.findAll())
      .find((e) => e.classId === assessment.classId && e.studentId === actor.id && e.status !== EnrollmentStatus.DROPPED);
    if (!enrollment) {
      throw new AuthorizationError('Bạn chưa được ghi danh vào lớp học chứa bài này.');
    }
    const existing = (await this.#submissionRepo.findAll())
      .find((s) => s.assessmentId === assessment.id && s.enrollmentId === enrollment.id) || null;
    return { assessment, enrollment, existing };
  }

  #assertWithinDueDate(assessment) {
    if (!assessment?.dueAt) return;
    const dueMs = Date.parse(assessment.dueAt);
    if (!Number.isNaN(dueMs) && this.#clock().getTime() > dueMs) {
      throw new BusinessRuleError('Đã quá hạn nộp bài tập / đề kiểm tra.');
    }
  }

  async #assertStudentOwnsSubmission(actor, submissionId) {
    if (!actor || actor.role !== UserRole.STUDENT) {
      throw new AuthorizationError('Chỉ Học viên mới được thao tác bài làm trực tuyến.');
    }
    const submission = await this.#submissionRepo.findById(submissionId);
    if (!submission) throw new NotFoundError('phiên làm bài', submissionId);
    const enrollment = await this.#enrollmentRepo.findById(submission.enrollmentId);
    if (!enrollment || enrollment.studentId !== actor.id) {
      throw new AuthorizationError('Bạn không sở hữu phiên làm bài này.');
    }
    const assessment = await this.#assessmentRepo.findById(submission.assessmentId);
    return { assessment, enrollment, submission };
  }
}
