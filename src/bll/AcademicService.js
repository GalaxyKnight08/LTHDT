import { Course } from '../domain/entities/Course.js';
import { Enrollment } from '../domain/entities/Enrollment.js';
import { LmsClass } from '../domain/entities/LmsClass.js';
import { ClassStatus, CourseStatus, EnrollmentStatus, UserRole } from '../domain/enums/LmsEnums.js';
import { AuthorizationError, BusinessRuleError, NotFoundError } from '../domain/errors/DomainErrors.js';

/**
 * BLL Service cho F1.2 (Khóa học T02, Lớp học T03, Ghi danh T04).
 * Áp dụng RBAC tại Service, ACID Transaction qua UnitOfWork và phát sự kiện C* qua LmsEventBus (Observer).
 */
export class AcademicService {
  #courseRepo;
  #classRepo;
  #enrollmentRepo;
  #userRepo;
  #unitOfWork;
  #eventBus;
  #rpc;
  #idGenerator;

  constructor({
    courseRepo,
    classRepo,
    enrollmentRepo,
    userRepo,
    unitOfWork,
    eventBus,
    rpc = null,
    idGenerator = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
  }) {
    this.#courseRepo = courseRepo;
    this.#classRepo = classRepo;
    this.#enrollmentRepo = enrollmentRepo;
    this.#userRepo = userRepo;
    this.#unitOfWork = unitOfWork;
    this.#eventBus = eventBus;
    this.#rpc = rpc;
    this.#idGenerator = idGenerator;
  }

  #assertAdmin(actor) {
    if (!actor || actor.role !== UserRole.ADMIN) {
      throw new AuthorizationError('Chỉ Admin mới có quyền quản lý khóa học, lớp học và ghi danh.');
    }
  }

  // --- F1.2.1: Khóa học (T02 - CRU Không xóa) ---
  async listCourses({ search = '', status = '' } = {}, actor = null) {
    const kw = search.trim().toLowerCase();
    const allCourses = await this.#courseRepo.findAll();

    // GV/HV thấy mọi khóa Đang mở + các khóa Đã lưu trữ mà chính họ từng giảng dạy / ghi danh
    let allowedArchivedCourseIds = null;
    if (actor && actor.role !== UserRole.ADMIN) {
      const classes = await this.#classRepo.findAll();
      if (actor.role === UserRole.TEACHER) {
        allowedArchivedCourseIds = new Set(
          classes.filter((cls) => cls.teacherId === actor.id).map((cls) => cls.courseId)
        );
      } else if (actor.role === UserRole.STUDENT) {
        const enrollments = await this.#enrollmentRepo.findAll();
        const enrolledClassIds = new Set(
          enrollments.filter((e) => e.studentId === actor.id).map((e) => e.classId)
        );
        allowedArchivedCourseIds = new Set(
          classes.filter((cls) => enrolledClassIds.has(cls.id)).map((cls) => cls.courseId)
        );
      } else {
        allowedArchivedCourseIds = new Set();
      }
    }

    return allCourses
      .filter((c) => {
        if (allowedArchivedCourseIds && c.status !== CourseStatus.OPEN && !allowedArchivedCourseIds.has(c.id)) {
          return false;
        }
        if (status && c.status !== status) return false;
        if (kw && !c.code.toLowerCase().includes(kw) && !c.name.toLowerCase().includes(kw)) return false;
        return true;
      })
      .map((c) => c.toDTO());
  }

  async createCourse(actor, payload) {
    this.#assertAdmin(actor);
    const code = (payload.code || '').trim().toUpperCase();
    if ((await this.#courseRepo.findAll()).some((c) => c.code === code)) {
      throw new BusinessRuleError(`Mã khóa học "${code}" đã tồn tại.`);
    }
    const course = new Course({
      id: this.#idGenerator('crs'),
      code,
      name: payload.name,
      outputStandard: payload.outputStandard,
      minScore: payload.minScore,
      description: payload.description,
      status: CourseStatus.OPEN,
    });
    const saved = await this.#courseRepo.insert(course);
    return (saved ?? course).toDTO();
  }

  async updateCourse(actor, courseId, payload) {
    this.#assertAdmin(actor);
    const course = await this.#courseRepo.findById(courseId);
    if (!course) throw new NotFoundError('khóa học', courseId);
    course.update(payload);
    await this.#courseRepo.update(course);
    return course.toDTO();
  }

  async toggleCourseArchive(actor, courseId) {
    this.#assertAdmin(actor);
    const course = await this.#courseRepo.findById(courseId);
    if (!course) throw new NotFoundError('khóa học', courseId);
    const next = course.status === CourseStatus.OPEN ? CourseStatus.ARCHIVED : CourseStatus.OPEN;
    course.setStatus(next);
    await this.#courseRepo.update(course);
    return course.toDTO();
  }

  // --- F1.2.2: Lớp học (T03 - CRU Không xóa) ---
  async listClasses(actor, { search = '', status = '', courseId = '' } = {}) {
    const kw = search.trim().toLowerCase();
    const [courses, users, enrollments, classes] = await Promise.all([
      this.#courseRepo.findAll(),
      this.#userRepo.findAll(),
      this.#enrollmentRepo.findAll(),
      this.#classRepo.findAll(),
    ]);
    const coursesById = new Map(courses.map((c) => [c.id, c]));
    const usersById = new Map(users.map((u) => [u.id, u]));

    let allowedClassIds = null;
    if (actor?.role === UserRole.STUDENT) {
      allowedClassIds = new Set(enrollments.filter((e) => e.studentId === actor.id).map((e) => e.classId));
    }

    return classes
      .filter((cls) => {
        if (actor?.role === UserRole.TEACHER && cls.teacherId !== actor.id) return false;
        if (allowedClassIds && !allowedClassIds.has(cls.id)) return false;
        if (status && cls.status !== status) return false;
        if (courseId && cls.courseId !== courseId) return false;
        if (kw && !cls.classCode.toLowerCase().includes(kw) && !cls.className.toLowerCase().includes(kw)) {
          return false;
        }
        return true;
      })
      .map((cls) => {
        const course = coursesById.get(cls.courseId);
        const teacher = usersById.get(cls.teacherId);
        const roster = enrollments.filter((e) => e.classId === cls.id);
        return {
          ...cls.toDTO(),
          courseCode: course?.code ?? 'N/A',
          courseName: course?.name ?? 'Không rõ khóa học',
          teacherName: teacher?.fullName ?? 'Chưa phân công',
          studentCount: roster.filter((e) => e.status !== EnrollmentStatus.DROPPED).length,
          totalEnrollments: roster.length,
        };
      });
  }

  async listTeachers() {
    return (await this.#userRepo.findAll())
      .filter((u) => u.role === UserRole.TEACHER && u.isActive())
      .map((u) => u.toPublicDTO());
  }

  async listAvailableStudents() {
    return (await this.#userRepo.findAll())
      .filter((u) => u.role === UserRole.STUDENT && u.isActive())
      .map((u) => u.toPublicDTO());
  }

  async createClass(actor, payload) {
    this.#assertAdmin(actor);
    const course = await this.#courseRepo.findById(payload.courseId);
    if (!course) throw new NotFoundError('khóa học', payload.courseId);
    if (course.status === CourseStatus.ARCHIVED) {
      throw new BusinessRuleError('Không thể mở lớp mới cho khóa học đang Lưu trữ.');
    }
    const teacher = await this.#userRepo.findById(payload.teacherId);
    if (!teacher || teacher.role !== UserRole.TEACHER || !teacher.isActive()) {
      throw new BusinessRuleError('Giảng viên được phân công phải đang hoạt động và có vai trò Giảng viên.');
    }
    const classCode = (payload.classCode || '').trim().toUpperCase();
    if ((await this.#classRepo.findAll()).some((c) => c.classCode === classCode)) {
      throw new BusinessRuleError(`Mã lớp "${classCode}" đã tồn tại.`);
    }

    const cls = new LmsClass({
      id: this.#idGenerator('cls'),
      courseId: payload.courseId,
      teacherId: payload.teacherId,
      classCode,
      className: payload.className,
      startDate: payload.startDate,
      endDate: payload.endDate,
      schedule: payload.schedule,
      status: payload.status || ClassStatus.ACTIVE,
    });
    const saved = await this.#classRepo.insert(cls);
    return (saved ?? cls).toDTO();
  }

  async updateClass(actor, classId, payload) {
    this.#assertAdmin(actor);
    const cls = await this.#classRepo.findById(classId);
    if (!cls) throw new NotFoundError('lớp học', classId);
    if (payload.teacherId) {
      const teacher = await this.#userRepo.findById(payload.teacherId);
      if (!teacher || teacher.role !== UserRole.TEACHER || !teacher.isActive()) {
        throw new BusinessRuleError('Giảng viên phân công không hợp lệ hoặc đang bị khóa.');
      }
    }
    cls.update(payload);
    await this.#classRepo.update(cls);
    return cls.toDTO();
  }

  async closeOrReopenClass(actor, classId, nextStatus) {
    this.#assertAdmin(actor);
    const cls = await this.#classRepo.findById(classId);
    if (!cls) throw new NotFoundError('lớp học', classId);
    cls.setStatus(nextStatus);
    await this.#classRepo.update(cls);
    return cls.toDTO();
  }

  // --- F1.2.3: Ghi danh (T04 - CRU Không xóa + Observer C* vào T14 trong ACID Transaction) ---
  async getClassRoster(actor, classId) {
    const cls = await this.#classRepo.findById(classId);
    if (!cls) throw new NotFoundError('lớp học', classId);
    if (actor?.role === UserRole.TEACHER && cls.teacherId !== actor.id) {
      throw new AuthorizationError('Giảng viên chỉ xem được danh sách lớp được phân công.');
    }
    const [users, enrollments] = await Promise.all([
      this.#userRepo.findAll(),
      this.#enrollmentRepo.findAll(),
    ]);
    const usersById = new Map(users.map((u) => [u.id, u]));
    return enrollments
      .filter((e) => {
        if (e.classId !== classId) return false;
        if (actor?.role === UserRole.STUDENT && e.studentId !== actor.id) return false;
        return true;
      })
      .map((e) => {
        const stu = usersById.get(e.studentId);
        return {
          ...e.toDTO(),
          studentName: stu?.fullName ?? 'Không rõ',
          studentPhone: stu?.phone ?? '',
          studentEmail: stu?.email ?? '',
          studentStatus: stu?.status ?? 'ACTIVE',
        };
      });
  }

  async enrollStudent(actor, { classId, studentId }) {
    this.#assertAdmin(actor);
    if (this.#rpc) {
      const enrolled = await this.#rpc.enrollStudent({ classId, studentId });
      await this.#eventBus?.notify({
        type: 'ENROLLMENT_CREATED',
        persistedByRpc: true,
        senderId: actor.id,
        recipientId: studentId,
        classId,
      });
      return enrolled;
    }
    const cls = await this.#classRepo.findById(classId);
    if (!cls) throw new NotFoundError('lớp học', classId);
    if (cls.status === ClassStatus.CLOSED) {
      throw new BusinessRuleError('Không thể ghi danh vào lớp học đã đóng.');
    }
    const student = await this.#userRepo.findById(studentId);
    if (!student || student.role !== UserRole.STUDENT || !student.isActive()) {
      throw new BusinessRuleError('Chỉ được ghi danh tài khoản Học viên đang hoạt động.');
    }
    const duplicate = (await this.#enrollmentRepo.findAll())
      .some((e) => e.classId === classId && e.studentId === studentId && e.status !== EnrollmentStatus.DROPPED);
    if (duplicate) {
      throw new BusinessRuleError('Học viên này đã được ghi danh vào lớp.');
    }

    return this.#unitOfWork.runInTransaction(async () => {
      const enrollment = new Enrollment({
        id: this.#idGenerator('enr'),
        classId,
        studentId,
        status: EnrollmentStatus.STUDYING,
      });
      const saved = await this.#enrollmentRepo.insert(enrollment);

      // C*: Tự động ghi thông báo qua GoF Observer trong cùng Transaction (lỗi -> Rollback toàn bộ!)
      await this.#eventBus.notify({
        type: 'ENROLLMENT_CREATED',
        senderId: actor.id,
        recipientId: studentId,
        classId,
        classCode: cls.classCode,
        className: cls.className,
      });

      return (saved ?? enrollment).toDTO();
    });
  }

  async updateEnrollmentStatus(actor, enrollmentId, nextStatus) {
    this.#assertAdmin(actor);
    const enrollment = await this.#enrollmentRepo.findById(enrollmentId);
    if (!enrollment) throw new NotFoundError('bản ghi ghi danh', enrollmentId);
    enrollment.transitionStatus(nextStatus);
    await this.#enrollmentRepo.update(enrollment);
    return enrollment.toDTO();
  }
}
