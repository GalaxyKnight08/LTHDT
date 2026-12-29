import { Lesson, LessonProgress, Material } from '../domain/entities/Lesson.js';
import { EnrollmentStatus, UserRole } from '../domain/enums/LmsEnums.js';
import { AuthorizationError, BusinessRuleError, NotFoundError } from '../domain/errors/DomainErrors.js';

/**
 * BLL Service cho nhánh F1.3 (Nội dung bài học T05, Học liệu T06, Tiến độ T07).
 * Thực thi xóa có điều kiện trên T05 (chỉ xóa khi chưa có T07 và xóa CASCADE T06) trong UnitOfWork.
 */
export class LearningService {
  #lessonRepo;
  #materialRepo;
  #progressRepo;
  #classRepo;
  #enrollmentRepo;
  #userRepo;
  #unitOfWork;
  #rpc;
  #paceTolerancePercent;
  #inactiveWarningDays;
  #idGenerator;
  #clock;

  constructor({
    lessonRepo,
    materialRepo,
    progressRepo,
    classRepo,
    enrollmentRepo,
    userRepo,
    unitOfWork,
    rpc = null,
    paceTolerancePercent = 15,
    inactiveWarningDays = 7,
    idGenerator = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    clock = () => new Date(),
  }) {
    this.#lessonRepo = lessonRepo;
    this.#materialRepo = materialRepo;
    this.#progressRepo = progressRepo;
    this.#classRepo = classRepo;
    this.#enrollmentRepo = enrollmentRepo;
    this.#userRepo = userRepo;
    this.#unitOfWork = unitOfWork;
    this.#rpc = rpc;
    this.#paceTolerancePercent = paceTolerancePercent;
    this.#inactiveWarningDays = inactiveWarningDays;
    this.#idGenerator = idGenerator;
    this.#clock = clock;
  }

  #assertClassEditPermission(actor, cls) {
    if (!actor || actor.role !== UserRole.TEACHER || cls.teacherId !== actor.id) {
      throw new AuthorizationError('Chỉ Giảng viên phụ trách lớp này mới được biên soạn bài học và học liệu.');
    }
  }

  async #assertClassViewPermission(actor, cls) {
    if (!actor) throw new AuthorizationError('Cần đăng nhập để xem nội dung lớp học.');
    if (actor.role === UserRole.ADMIN) return;
    if (actor.role === UserRole.TEACHER) {
      if (cls.teacherId !== actor.id) {
        throw new AuthorizationError('Giảng viên chỉ được truy cập lớp mình phụ trách.');
      }
      return;
    }
    const enrolled = (await this.#enrollmentRepo.findAll())
      .some((e) => e.classId === cls.id && e.studentId === actor.id && e.status !== EnrollmentStatus.DROPPED);
    if (!enrolled) {
      throw new AuthorizationError('Bạn chưa được ghi danh vào lớp học này.');
    }
  }

  async listLessonsByClass(actor, classId) {
    const [cls, materials, progressRows, enrollments, allLessons] = await Promise.all([
      this.#classRepo.findById(classId),
      this.#materialRepo.findAll(),
      this.#progressRepo.findAll(),
      actor?.role === UserRole.STUDENT ? this.#enrollmentRepo.findAll() : Promise.resolve([]),
      this.#lessonRepo.findAll(),
    ]);
    if (!cls) throw new NotFoundError('lớp học', classId);
    await this.#assertClassViewPermission(actor, cls);
    const myEnrollment =
      actor.role === UserRole.STUDENT
        ? enrollments.find((e) => e.classId === classId && e.studentId === actor.id && e.status !== EnrollmentStatus.DROPPED)
        : null;

    return allLessons
      .filter((l) => {
        if (l.classId !== classId) return false;
        if (actor.role === UserRole.STUDENT && !l.isPublished) return false;
        return true;
      })
      .sort((a, b) => a.orderIndex - b.orderIndex)
      .map((l) => {
        const lessonMaterials = materials.filter((m) => m.lessonId === l.id).map((m) => m.toDTO());
        const lessonProgress = progressRows.filter((p) => p.lessonId === l.id);
        const completedCount = lessonProgress.filter((p) => p.isCompleted).length;
        const myProgressRow = myEnrollment
          ? lessonProgress.find((p) => p.enrollmentId === myEnrollment.id)
          : null;
        return {
          ...l.toDTO(),
          materials: lessonMaterials,
          progressRecordCount: lessonProgress.length,
          completedStudentCount: completedCount,
          canDelete: lessonProgress.length === 0,
          myCompleted: Boolean(myProgressRow?.isCompleted),
          myCompletedAt: myProgressRow?.completedAt ?? null,
        };
      });
  }

  // --- F1.3.1: Biên soạn & xóa bài học (T05) + học liệu (T06) ---
  async createLesson(actor, { classId, title, description, orderIndex, isPublished = false }) {
    const [cls, allLessons] = await Promise.all([
      this.#classRepo.findById(classId),
      this.#lessonRepo.findAll(),
    ]);
    if (!cls) throw new NotFoundError('lớp học', classId);
    this.#assertClassEditPermission(actor, cls);

    const existing = allLessons.filter((l) => l.classId === classId);
    const nextOrder = orderIndex ?? (existing.length > 0 ? Math.max(...existing.map((l) => l.orderIndex)) + 1 : 1);
    const parsedOrder = Number(nextOrder);
    if (Number.isInteger(parsedOrder) && parsedOrder >= 1 && existing.some((l) => l.orderIndex === parsedOrder)) {
      throw new BusinessRuleError(`Thứ tự bài học ${parsedOrder} đã tồn tại trong lớp. Vui lòng chọn số khác.`);
    }

    const lesson = new Lesson({
      id: this.#idGenerator('les'),
      classId,
      createdBy: actor.id,
      title,
      description,
      orderIndex: nextOrder,
      isPublished,
      createdAt: this.#clock().toISOString(),
      updatedAt: this.#clock().toISOString(),
    });
    const saved = await this.#lessonRepo.insert(lesson);
    return (saved ?? lesson).toDTO();
  }

  async updateLesson(actor, lessonId, { title, description, orderIndex, isPublished }) {
    const lesson = await this.#lessonRepo.findById(lessonId);
    if (!lesson) throw new NotFoundError('bài học', lessonId);
    const [cls, allLessons] = await Promise.all([
      this.#classRepo.findById(lesson.classId),
      orderIndex !== undefined ? this.#lessonRepo.findAll() : Promise.resolve([]),
    ]);
    this.#assertClassEditPermission(actor, cls);

    if (orderIndex !== undefined) {
      const parsedOrder = Number(orderIndex);
      if (Number.isInteger(parsedOrder) && parsedOrder >= 1) {
        const duplicate = allLessons.some(
          (l) => l.classId === lesson.classId && l.id !== lessonId && l.orderIndex === parsedOrder
        );
        if (duplicate) {
          throw new BusinessRuleError(`Thứ tự bài học ${parsedOrder} đã tồn tại trong lớp. Vui lòng chọn số khác.`);
        }
      }
    }

    lesson.update({ title, description, orderIndex, isPublished }, this.#clock().toISOString());
    await this.#lessonRepo.update(lesson);
    return lesson.toDTO();
  }

  async saveLessonOrder(actor, classId, orderedLessonIds) {
    if (!actor || actor.role !== UserRole.TEACHER) {
      throw new AuthorizationError('Chỉ Giảng viên phụ trách lớp này mới được sắp xếp bài học.');
    }
    if (!Array.isArray(orderedLessonIds) || orderedLessonIds.length === 0) {
      throw new BusinessRuleError('Danh sách thứ tự bài học không hợp lệ.');
    }
    const uniqueIds = new Set(orderedLessonIds.filter(Boolean));
    if (uniqueIds.size !== orderedLessonIds.length) {
      throw new BusinessRuleError('Danh sách bài học chứa phần tử trùng lặp hoặc rỗng.');
    }

    if (this.#rpc?.reorderLessons) {
      return this.#rpc.reorderLessons({ classId, lessonIds: orderedLessonIds });
    }

    const [cls, allLessons] = await Promise.all([
      this.#classRepo.findById(classId),
      this.#lessonRepo.findAll(),
    ]);
    if (!cls) throw new NotFoundError('lớp học', classId);
    this.#assertClassEditPermission(actor, cls);

    const classLessons = allLessons.filter((l) => l.classId === classId);
    const byId = new Map(classLessons.map((l) => [l.id, l]));
    if (classLessons.length !== orderedLessonIds.length || orderedLessonIds.some((id) => !byId.has(id))) {
      throw new BusinessRuleError('Danh sách bài học không khớp với dữ liệu lớp hiện tại. Vui lòng tải lại trang.');
    }

    const now = this.#clock().toISOString();
    return this.#unitOfWork.runInTransaction(async () => {
      const changed = [];
      for (let i = 0; i < orderedLessonIds.length; i += 1) {
        const entity = byId.get(orderedLessonIds[i]);
        const nextOrder = i + 1;
        if (entity.orderIndex !== nextOrder) {
          entity.update({ orderIndex: nextOrder }, now);
          changed.push(entity);
        }
      }
      await Promise.all(changed.map((item) => this.#lessonRepo.update(item)));
      return orderedLessonIds.map((id) => byId.get(id).toDTO());
    });
  }

  async reorderLesson(actor, lessonId, direction) {
    const lesson = await this.#lessonRepo.findById(lessonId);
    if (!lesson) throw new NotFoundError('bài học', lessonId);
    const [cls, allLessons] = await Promise.all([
      this.#classRepo.findById(lesson.classId),
      this.#lessonRepo.findAll(),
    ]);
    this.#assertClassEditPermission(actor, cls);

    const classLessons = allLessons
      .filter((l) => l.classId === lesson.classId)
      .sort((a, b) => a.orderIndex - b.orderIndex || a.createdAt.localeCompare(b.createdAt));
    const idx = classLessons.findIndex((l) => l.id === lessonId);
    const targetIdx = direction === 'UP' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= classLessons.length) {
      return classLessons.map((l) => l.toDTO());
    }

    const reordered = [...classLessons];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(targetIdx, 0, moved);
    await this.saveLessonOrder(actor, lesson.classId, reordered.map((l) => l.id));
    return true;
  }

  async deleteLesson(actor, lessonId) {
    const lesson = await this.#lessonRepo.findById(lessonId);
    if (!lesson) throw new NotFoundError('bài học', lessonId);
    const [cls, allProgress] = await Promise.all([
      this.#classRepo.findById(lesson.classId),
      this.#progressRepo.findAll(),
    ]);
    this.#assertClassEditPermission(actor, cls);

    const hasProgress = allProgress.some((p) => p.lessonId === lessonId);
    if (hasProgress) {
      throw new BusinessRuleError(
        'Bài học đã có dữ liệu tiến độ học tập (T07) nên bị khóa xóa theo quy tắc 2-2-8-2.'
      );
    }

    return this.#unitOfWork.runInTransaction(async () => {
      const childMaterials = (await this.#materialRepo.findAll()).filter((m) => m.lessonId === lessonId);
      for (const mat of childMaterials) {
        await this.#materialRepo.deleteById(mat.id);
      }
      await this.#lessonRepo.deleteById(lessonId);
      return true;
    });
  }

  async addMaterial(actor, { lessonId, title, fileType = 'PDF', fileUrl, fileSize = 0 }) {
    const lesson = await this.#lessonRepo.findById(lessonId);
    if (!lesson) throw new NotFoundError('bài học', lessonId);
    const cls = await this.#classRepo.findById(lesson.classId);
    this.#assertClassEditPermission(actor, cls);

    const now = this.#clock().toISOString();
    const material = new Material({
      id: this.#idGenerator('mat'),
      lessonId,
      createdBy: actor.id,
      title,
      fileType,
      fileUrl,
      fileSize,
      createdAt: now,
      updatedAt: now,
    });
    const saved = await this.#materialRepo.insert(material);
    return (saved ?? material).toDTO();
  }

  async deleteMaterial(actor, materialId) {
    const mat = await this.#materialRepo.findById(materialId);
    if (!mat) throw new NotFoundError('học liệu', materialId);
    const lesson = await this.#lessonRepo.findById(mat.lessonId);
    if (!lesson) throw new NotFoundError('bài học', mat.lessonId);
    const cls = await this.#classRepo.findById(lesson.classId);
    if (actor?.role !== UserRole.ADMIN) {
      this.#assertClassEditPermission(actor, cls);
    }
    await this.#materialRepo.deleteById(materialId);
    return true;
  }

  // --- F1.3.2: Khai thác học liệu & đánh dấu hoàn thành bài học (T07 CRU Không xóa) ---
  async getStudentCurriculum(actor, classId) {
    if (!actor || actor.role !== UserRole.STUDENT) {
      throw new AuthorizationError('Chức năng Các bài học dành cho Học viên.');
    }
    const cls = await this.#classRepo.findById(classId);
    if (!cls) throw new NotFoundError('lớp học', classId);
    const enrollment = (await this.#enrollmentRepo.findAll())
      .find((e) => e.classId === classId && e.studentId === actor.id && e.status !== EnrollmentStatus.DROPPED);
    if (!enrollment) {
      throw new AuthorizationError('Bạn chưa được ghi danh vào lớp học này.');
    }

    const lessons = await this.listLessonsByClass(actor, classId);
    const completedCount = lessons.filter((l) => l.myCompleted).length;
    const totalCount = lessons.length;
    const completionPercent = totalCount === 0 ? 0 : Math.round((completedCount / totalCount) * 100);

    return {
      enrollment: enrollment.toDTO(),
      lessons,
      completedCount,
      totalCount,
      completionPercent,
    };
  }

  async markLessonCompleted(actor, { enrollmentId, lessonId }) {
    if (!actor || actor.role !== UserRole.STUDENT) {
      throw new AuthorizationError('Chỉ Học viên mới được xác nhận hoàn thành bài học của mình.');
    }
    const enrollment = await this.#enrollmentRepo.findById(enrollmentId);
    if (!enrollment) throw new NotFoundError('bản ghi ghi danh', enrollmentId);
    if (enrollment.studentId !== actor.id) {
      throw new AuthorizationError('Bạn chỉ được ghi nhận tiến độ cho chính mình.');
    }
    const lesson = await this.#lessonRepo.findById(lessonId);
    if (!lesson || lesson.classId !== enrollment.classId || !lesson.isPublished) {
      throw new BusinessRuleError('Bài học không tồn tại hoặc chưa xuất bản cho lớp của bạn.');
    }

    const now = this.#clock().toISOString();
    const existing = (await this.#progressRepo.findAll())
      .find((p) => p.enrollmentId === enrollmentId && p.lessonId === lessonId);

    if (existing) {
      existing.markCompleted(now);
      await this.#progressRepo.update(existing);
      return existing.toDTO();
    }

    const created = new LessonProgress({
      id: this.#idGenerator('prg'),
      enrollmentId,
      lessonId,
      isCompleted: true,
      completedAt: now,
      lastAccessedAt: now,
      updatedAt: now,
    });
    const saved = await this.#progressRepo.insert(created);
    return (saved ?? created).toDTO();
  }

  // --- F1.3.3: Theo dõi tiến độ hoàn thành bài học theo lớp (AD, GV) ---
  async getClassProgressReport(actor, classId) {
    if (!actor || actor.role === UserRole.STUDENT) {
      throw new AuthorizationError('Chỉ Admin hoặc Giảng viên mới được xem ma trận tiến độ cả lớp.');
    }
    const cls = await this.#classRepo.findById(classId);
    if (!cls) throw new NotFoundError('lớp học', classId);
    if (actor.role === UserRole.TEACHER && cls.teacherId !== actor.id) {
      throw new AuthorizationError('Giảng viên chỉ xem được tiến độ của lớp mình phụ trách.');
    }

    const [allLessons, allEnrollments, users, progressRows] = await Promise.all([
      this.#lessonRepo.findAll(),
      this.#enrollmentRepo.findAll(),
      this.#userRepo.findAll(),
      this.#progressRepo.findAll(),
    ]);

    const publishedLessons = allLessons
      .filter((l) => l.classId === classId && l.isPublished)
      .sort((a, b) => a.orderIndex - b.orderIndex);

    const activeEnrollments = allEnrollments
      .filter((e) => e.classId === classId && e.status !== EnrollmentStatus.DROPPED);
    const usersById = new Map(users.map((u) => [u.id, u]));

    const MS_PER_DAY = 24 * 60 * 60 * 1000;
    const nowMs = this.#clock().getTime();
    const startMs = Date.parse(cls.startDate);
    const endRawMs = Date.parse(cls.endDate);
    const hasScheduleWindow = Number.isFinite(startMs) && Number.isFinite(endRawMs) && endRawMs >= startMs;
    const endInclusiveMs = hasScheduleWindow ? endRawMs + MS_PER_DAY : NaN;

    let classPhase = 'IN_PROGRESS';
    let expectedPercent = 0;
    let daysSinceStart = 0;
    if (hasScheduleWindow) {
      if (nowMs < startMs) {
        classPhase = 'NOT_STARTED';
        expectedPercent = 0;
        daysSinceStart = 0;
      } else if (nowMs >= endInclusiveMs) {
        classPhase = 'ENDED';
        expectedPercent = 100;
        daysSinceStart = Math.floor((nowMs - startMs) / MS_PER_DAY);
      } else {
        classPhase = 'IN_PROGRESS';
        const durationMs = Math.max(MS_PER_DAY, endInclusiveMs - startMs);
        expectedPercent = Math.max(0, Math.min(100, Math.round(((nowMs - startMs) / durationMs) * 100)));
        daysSinceStart = Math.floor((nowMs - startMs) / MS_PER_DAY);
      }
    }

    const students = activeEnrollments.map((enr) => {
      const stu = usersById.get(enr.studentId);
      const enrProgress = progressRows.filter((p) => p.enrollmentId === enr.id);
      const progressByLesson = new Map(enrProgress.map((p) => [p.lessonId, p]));

      const lessonStatuses = publishedLessons.map((les) => {
        const pr = progressByLesson.get(les.id);
        return {
          lessonId: les.id,
          isCompleted: Boolean(pr?.isCompleted),
          completedAt: pr?.completedAt ?? null,
        };
      });

      const completedCount = lessonStatuses.filter((s) => s.isCompleted).length;
      const percent = publishedLessons.length === 0 ? null : Math.round((completedCount / publishedLessons.length) * 100);
      const latestAccess = enrProgress.reduce((max, p) => {
        const t = new Date(p.lastAccessedAt).getTime();
        return t > max ? t : max;
      }, 0);

      const enrolledMs = Date.parse(enr.enrolledAt);
      const baseAnchorMs = latestAccess > 0 ? latestAccess : (Number.isFinite(enrolledMs) ? enrolledMs : startMs);
      const effectiveAnchorMs = Number.isFinite(startMs) && Number.isFinite(baseAnchorMs)
        ? Math.max(startMs, baseAnchorMs)
        : baseAnchorMs;
      const daysInactive =
        classPhase === 'NOT_STARTED' || !Number.isFinite(effectiveAnchorMs)
          ? 0
          : Math.max(0, Math.floor((nowMs - effectiveAnchorMs) / MS_PER_DAY));

      let paceStatus = 'ON_TRACK';
      let paceGap = null;
      let isBehindPace = false;
      let isInactive = false;
      const warningReasons = [];

      if (publishedLessons.length === 0) {
        paceStatus = 'NO_LESSONS';
      } else if (percent === 100) {
        paceStatus = 'COMPLETED';
        paceGap = hasScheduleWindow ? percent - expectedPercent : null;
      } else if (classPhase === 'NOT_STARTED') {
        paceStatus = 'NOT_STARTED';
      } else {
        if (hasScheduleWindow) {
          paceGap = percent - expectedPercent;
          isBehindPace = paceGap < -this.#paceTolerancePercent;
          if (isBehindPace) {
            warningReasons.push(`Chậm nhịp (${paceGap}%)`);
          }
        }
        if (daysSinceStart >= this.#inactiveWarningDays && daysInactive >= this.#inactiveWarningDays) {
          isInactive = true;
          warningReasons.push(latestAccess > 0 ? `Ngưng ${daysInactive} ngày` : `Chưa mở bài (${daysInactive} ngày)`);
        }
        paceStatus = isBehindPace || isInactive ? 'NEEDS_REMINDER' : 'ON_TRACK';
      }

      return {
        enrollmentId: enr.id,
        studentId: enr.studentId,
        studentName: stu?.fullName ?? 'Không rõ',
        studentPhone: stu?.phone ?? '',
        studentEmail: stu?.email ?? '',
        completedCount,
        totalLessons: publishedLessons.length,
        percent,
        paceGap,
        paceStatus,
        daysInactive,
        isBehindPace,
        isInactive,
        needsReminder: paceStatus === 'NEEDS_REMINDER',
        warningReasons,
        lastAccessedAt: latestAccess > 0 ? new Date(latestAccess).toISOString() : null,
        lessonStatuses,
      };
    });

    const totalStudents = students.length;
    const avgPercent =
      totalStudents === 0 || publishedLessons.length === 0
        ? null
        : Math.round(students.reduce((sum, s) => sum + s.percent, 0) / totalStudents);
    const fullCompletedCount = students.filter((s) => s.totalLessons > 0 && s.percent === 100).length;
    const behindPaceCount = students.filter((s) => s.isBehindPace).length;
    const inactiveCount = students.filter((s) => s.isInactive).length;
    const needsReminderCount = students.filter((s) => s.needsReminder).length;

    return {
      classInfo: cls.toDTO(),
      publishedLessons: publishedLessons.map((l) => l.toDTO()),
      metrics: {
        totalStudents,
        totalPublishedLessons: publishedLessons.length,
        avgPercent,
        expectedPercent: hasScheduleWindow ? expectedPercent : null,
        classPhase,
        daysSinceStart,
        paceTolerancePercent: this.#paceTolerancePercent,
        inactiveWarningDays: this.#inactiveWarningDays,
        fullCompletedCount,
        behindPaceCount,
        inactiveCount,
        needsReminderCount,
      },
      students,
    };
  }
}
