import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AdminUser,
  BaseUser,
  StudentUser,
  TeacherUser,
  createUserEntity,
} from '../../src/domain/entities/BaseUser.js';
import { Course } from '../../src/domain/entities/Course.js';
import { LmsClass } from '../../src/domain/entities/LmsClass.js';
import { Enrollment } from '../../src/domain/entities/Enrollment.js';
import { Lesson, LessonProgress, Material } from '../../src/domain/entities/Lesson.js';
import { Assessment, ExamViolationLog, Submission } from '../../src/domain/entities/Assessment.js';
import { AssessmentResult, ResultDiscussion } from '../../src/domain/entities/AssessmentResult.js';
import { Certificate } from '../../src/domain/entities/Certificate.js';
import {
  AssessmentType,
  CertificateStatus,
  ClassStatus,
  CourseStatus,
  EnrollmentStatus,
  NotificationType,
  SubmissionStatus,
  UserRole,
  UserStatus,
  ViolationType,
} from '../../src/domain/enums/LmsEnums.js';
import {
  AppError,
  AuthorizationError,
  BusinessRuleError,
  DataModeViolationError,
  ValidationError,
} from '../../src/domain/errors/DomainErrors.js';
import { IDataStoreAdapter } from '../../src/domain/patterns/adapter/IDataStoreAdapter.js';
import { SupabaseJsonAdapter } from '../../src/domain/patterns/adapter/SupabaseJsonAdapter.js';
import { CamelCaseDtoAdapter } from '../../src/domain/patterns/adapter/CamelCaseDtoAdapter.js';
import { LmsEventBus } from '../../src/domain/patterns/observer/LmsEventBus.js';
import { NotificationObserver } from '../../src/domain/patterns/observer/NotificationObserver.js';
import { UiSyncObserver } from '../../src/domain/patterns/observer/UiSyncObserver.js';
import { IReadRepository } from '../../src/dal/interfaces/IRepositories.js';
import {
  AppendOnlyRepository,
  CrudRepository,
  CruRepository,
} from '../../src/dal/repositories/LmsRepositories.js';
import { MockDataStore } from '../../src/dal/mock/MockUnitOfWork.js';
import { APP_CONFIG } from '../../config/app.config.js';
import { createAppContainer } from '../../src/appContainer.js';
import { hashPasswordSync } from '../../src/bll/PasswordHasher.js';
import { AuthService } from '../../src/bll/AuthService.js';
import { UserService } from '../../src/bll/UserService.js';
import { AcademicService } from '../../src/bll/AcademicService.js';
import { AssessmentService } from '../../src/bll/AssessmentService.js';
import { NotificationService } from '../../src/bll/NotificationService.js';
import { ReportService } from '../../src/bll/ReportService.js';
import {
  renderGroupedBarChartSvg,
  renderHorizontalBarChartSvg,
  renderRadar4SkillsSvg,
} from '../../src/ui/shared/svgCharts.js';

const DEMO_HASH = hashPasswordSync('Lexis@123456');

test('UT-01: BaseUser ngăn khởi tạo trực tiếp và hỗ trợ đa hình LSP cho Admin/Teacher/Student', () => {
  // Arrange & Act
  assert.throws(
    () =>
      new BaseUser({
        id: 'u-0',
        email: 'base@lexis.vn',
        fullName: 'Base Abstract',
        role: UserRole.ADMIN,
        passwordHash: DEMO_HASH,
      }),
    ValidationError
  );

  const users = [
    createUserEntity({ id: 'u-1', email: 'ad@lexis.vn', fullName: 'Quản trị', role: UserRole.ADMIN, passwordHash: DEMO_HASH }),
    createUserEntity({ id: 'u-2', email: 'gv@lexis.vn', fullName: 'Giảng viên', role: UserRole.TEACHER, passwordHash: DEMO_HASH }),
    createUserEntity({ id: 'u-3', email: 'hv@lexis.vn', fullName: 'Học viên', role: UserRole.STUDENT, passwordHash: DEMO_HASH }),
  ];

  // Assert
  assert.ok(users[0] instanceof AdminUser && users[0] instanceof BaseUser);
  assert.ok(users[1] instanceof TeacherUser && users[1] instanceof BaseUser);
  assert.ok(users[2] instanceof StudentUser && users[2] instanceof BaseUser);
  assert.deepEqual(
    users.map((u) => u.getDefaultLandingRoute()),
    ['pages/f1.2.1-courses.html', 'pages/f1.2.2-classes.html', 'pages/f1.2.3-enrollments.html']
  );
  assert.equal(users[0].canAccessCapability('users:manage'), true);
  assert.equal(users[2].canAccessCapability('users:manage'), false);

  // Supabase Auth hydration: cho phép passwordHash = null khi có auth_uid, nhưng vẫn chặn hash ngắn không hợp lệ
  const supabaseUser = new SupabaseJsonAdapter().adaptRowToDomain('users', {
    id: 'u-supa',
    email: 'supa@lexis.vn',
    full_name: 'Supabase Auth User',
    role: UserRole.STUDENT,
    status: UserStatus.ACTIVE,
    password_hash: null,
    auth_uid: '10000000-0000-4000-8000-000000000099',
  });
  assert.equal(supabaseUser.passwordHash, null);
  assert.equal(supabaseUser.supabaseAuthUid, '10000000-0000-4000-8000-000000000099');
  assert.throws(
    () =>
      createUserEntity({
        id: 'u-weak',
        email: 'weak@lexis.vn',
        fullName: 'Weak Hash',
        role: UserRole.STUDENT,
        passwordHash: '123456',
      }),
    ValidationError
  );
});

test('UT-02: Tài khoản bị khóa (LOCKED) bị vô hiệu hóa mọi quyền và bị từ chối khi assertActive()', () => {
  // Arrange
  const lockedTeacher = createUserEntity({
    id: 'u-lock',
    email: 'lock@lexis.vn',
    fullName: 'GV Đã Khóa',
    role: UserRole.TEACHER,
    status: UserStatus.LOCKED,
    passwordHash: DEMO_HASH,
  });

  // Act & Assert
  assert.equal(lockedTeacher.isActive(), false);
  assert.equal(lockedTeacher.canAccessCapability('grading:rubric'), false);
  assert.throws(() => lockedTeacher.assertActive(), AuthorizationError);
});

test('UT-03: Course kiểm tra biên minScore 0..10 và chặn sửa khi ở trạng thái ARCHIVED', () => {
  // Arrange
  assert.throws(
    () =>
      new Course({
        id: 'c-bad',
        code: 'IELTS-ERR',
        name: 'Khóa Lỗi',
        outputStandard: 'Band 6.5',
        minScore: 10.5,
      }),
    ValidationError
  );

  const course = new Course({
    id: 'c-1',
    code: 'IELTS-65',
    name: 'IELTS Intensive',
    outputStandard: 'IELTS 6.5',
    minScore: 6.5,
    status: CourseStatus.OPEN,
  });

  // Act
  course.setStatus(CourseStatus.ARCHIVED);

  // Assert
  assert.throws(() => course.update({ name: 'Tên mới khi đã lưu trữ' }), BusinessRuleError);
  course.setStatus(CourseStatus.OPEN);
  course.update({ name: 'IELTS Intensive Updated' });
  assert.equal(course.name, 'IELTS Intensive Updated');
});

test('UT-04: LmsClass kiểm tra ngày khai giảng <= ngày kết thúc và chặn CLOSED -> UPCOMING', () => {
  // Arrange & Act & Assert
  assert.throws(
    () =>
      new LmsClass({
        id: 'cls-bad',
        courseId: 'c-1',
        teacherId: 'u-2',
        classCode: 'ERR-01',
        className: 'Lớp sai ngày',
        startDate: '2026-12-20',
        endDate: '2026-10-01',
      }),
    ValidationError
  );

  const cls = new LmsClass({
    id: 'cls-ok',
    courseId: 'c-1',
    teacherId: 'u-2',
    classCode: 'K12-OK',
    className: 'Lớp hợp lệ',
    startDate: '2026-09-01',
    endDate: '2026-12-01',
    status: ClassStatus.CLOSED,
  });
  assert.throws(() => cls.setStatus(ClassStatus.UPCOMING), BusinessRuleError);
});

test('UT-05: Enrollment chặn chuyển COMPLETED -> DROPPED và ghi nhận completedAt', () => {
  // Arrange
  const enrollment = new Enrollment({
    id: 'enr-t1',
    classId: 'cls-1',
    studentId: 'hv-1',
    status: EnrollmentStatus.STUDYING,
  });

  // Act
  enrollment.transitionStatus(EnrollmentStatus.COMPLETED, '2026-12-01T10:00:00.000Z');

  // Assert
  assert.equal(enrollment.status, EnrollmentStatus.COMPLETED);
  assert.equal(enrollment.completedAt, '2026-12-01T10:00:00.000Z');
  assert.throws(() => enrollment.transitionStatus(EnrollmentStatus.DROPPED), BusinessRuleError);
});

test('UT-06: Submission State Machine khóa nộp đè SUBMITTED/AUTO_SUBMITTED/GRADED, chặn nộp rỗng & quá hạn', () => {
  // Arrange
  const sub = new Submission({
    id: 'sub-t1',
    assessmentId: 'asm-1',
    enrollmentId: 'enr-1',
    status: SubmissionStatus.IN_PROGRESS,
  });

  // Act & Assert: không chấm khi IN_PROGRESS, không nộp thủ công rỗng
  assert.throws(() => sub.markGraded(), BusinessRuleError);
  assert.throws(() => sub.submit({ content: '   ', fileUrl: null, autoSubmit: false }), ValidationError);

  // Nộp hợp lệ -> SUBMITTED -> chặn nộp đè ngay cả khi chưa GRADED
  sub.submit({ content: 'Essay submitted', autoSubmit: false }, '2026-11-20T12:00:00.000Z');
  assert.equal(sub.status, SubmissionStatus.SUBMITTED);
  assert.throws(() => sub.submit({ content: 'Overwrite SUBMITTED' }), BusinessRuleError);

  sub.markGraded();
  assert.equal(sub.status, SubmissionStatus.GRADED);
  assert.throws(() => sub.submit({ content: 'Overwrite GRADED' }), BusinessRuleError);

  // AUTO_SUBMITTED cũng không thể nộp đè, nhưng autoSubmit=true cho phép nộp rỗng
  const autoSub = new Submission({
    id: 'sub-t2',
    assessmentId: 'asm-1',
    enrollmentId: 'enr-1',
    status: SubmissionStatus.IN_PROGRESS,
  });
  autoSub.submit({ content: null, fileUrl: null, autoSubmit: true }, '2026-11-20T12:05:00.000Z');
  assert.equal(autoSub.status, SubmissionStatus.AUTO_SUBMITTED);
  assert.throws(() => autoSub.submit({ content: 'Bypass lock' }), BusinessRuleError);
});

test('UT-07: AssessmentResult tính điểm trung bình các kỹ năng hợp lệ và tăng revisionCount khi sửa điểm', () => {
  // Arrange
  const res = new AssessmentResult({
    id: 'res-t1',
    submissionId: 'sub-t1',
    gradedBy: 'gv-1',
    listeningScore: 7.0,
    speakingScore: 6.5,
    readingScore: 7.5,
    writingScore: 6.5,
    revisionCount: 0,
  });

  // Act
  const avgBefore = res.getAverageScore();
  res.reviseScores({ speakingScore: 7.0, feedback: 'Chấm lại Speaking sau khi nghe băng' });

  // Assert
  assert.equal(avgBefore, 6.9);
  assert.equal(res.revisionCount, 1);
  assert.equal(res.getAverageScore(), 7.0);
});

test('UT-08: Certificate khóa cứng dữ liệu *_snap và ép nhập lý do khi thu hồi', () => {
  // Arrange
  const cert = new Certificate({
    id: 'cert-t1',
    enrollmentId: 'enr-t1',
    certCode: 'LEX-2026-TEST',
    studentNameSnap: 'Lê Hoàng Nam',
    courseNameSnap: 'IELTS 6.5',
    scoresSnap: { listening: 7, speaking: 6.5, reading: 7, writing: 6.5, overall: 6.8 },
  });

  // Act & Assert
  assert.ok(Object.isFrozen(cert.scoresSnap));
  assert.throws(() => cert.attemptModifySnapshot(), DataModeViolationError);
  assert.throws(() => cert.revoke('ngắn'), ValidationError);
  cert.revoke('Phát hiện gian lận khi hậu kiểm.');
  assert.equal(cert.status, CertificateStatus.REVOKED);
});

test('UT-09: Tầng DAL thực thi đúng chế độ dữ liệu 2-2-8-2 (CRU, CR Append-only, CRUD)', async () => {
  // Arrange
  const fakeStore = {
    tables: {
      courses: [
        {
          id: 'c-1',
          code: 'IELTS-65',
          name: 'IELTS',
          output_standard: '6.5',
          min_score: 6.5,
          description: null,
          status: 'OPEN',
          created_at: '2026-09-01T00:00:00.000Z',
        },
      ],
      exam_violation_logs: [
        {
          id: 'v-1',
          submission_id: 's-1',
          violation_type: 'TAB_SWITCH',
          detail: 'Test',
          occurred_at: '2026-09-01T00:00:00.000Z',
        },
      ],
      notifications: [
        {
          id: 'n-1',
          sender_id: null,
          recipient_id: 'u-1',
          class_id: null,
          title: 'Thông báo',
          content: 'Nội dung',
          type: 'GENERAL',
          is_read: false,
          read_at: null,
          created_at: '2026-09-01T00:00:00.000Z',
        },
      ],
    },
    getTable(name) { return this.tables[name]; },
    save() {},
  };
  const adapter = new SupabaseJsonAdapter();
  const cruCourseRepo = new CruRepository('courses', 'T02', fakeStore, adapter);
  const appendLogRepo = new AppendOnlyRepository('exam_violation_logs', 'T10', fakeStore, adapter);
  const crudNotifRepo = new CrudRepository('notifications', fakeStore, adapter);

  // Act & Assert
  await assert.rejects(() => cruCourseRepo.deleteById('c-1'), DataModeViolationError);
  await assert.rejects(() => appendLogRepo.update({ id: 'v-1' }), DataModeViolationError);
  await assert.rejects(() => appendLogRepo.deleteById('v-1'), DataModeViolationError);
  assert.equal(await crudNotifRepo.deleteById('n-1'), true);
  assert.equal(fakeStore.tables.notifications.length, 0);
});

test('UT-10: GoF Adapter — SupabaseJsonAdapter và CamelCaseDtoAdapter chuyển đổi đa nguồn về cùng Course Entity', () => {
  // Arrange
  const snakeAdapter = new SupabaseJsonAdapter();
  const camelAdapter = new CamelCaseDtoAdapter();
  const snakeRow = {
    id: 'c-10',
    code: 'BIZ-B2',
    name: 'Business English B2',
    output_standard: 'CEFR B2',
    min_score: 7.0,
    description: 'Adapter test',
    status: 'OPEN',
    created_at: '2026-09-01T00:00:00.000Z',
  };
  const camelRow = {
    id: 'c-10',
    code: 'BIZ-B2',
    name: 'Business English B2',
    outputStandard: 'CEFR B2',
    minScore: 7.0,
    description: 'Adapter test',
    status: 'OPEN',
    createdAt: '2026-09-01T00:00:00.000Z',
  };

  // Act
  const domainFromSnake = snakeAdapter.adaptRowToDomain('courses', snakeRow);
  const domainFromCamel = camelAdapter.adaptRowToDomain('courses', camelRow);
  const roundTripSnake = snakeAdapter.adaptEntityToRaw('courses', domainFromCamel);

  // Assert
  assert.ok(snakeAdapter instanceof IDataStoreAdapter);
  assert.ok(camelAdapter instanceof IDataStoreAdapter);
  assert.deepEqual(domainFromSnake.toDTO(), domainFromCamel.toDTO());
  assert.equal(roundTripSnake.output_standard, 'CEFR B2');
  assert.equal(roundTripSnake.min_score, 7.0);
});

test('UT-11: GoF Observer — LmsEventBus phát bất đồng bộ tuần tự cho nhiều Observer và hỗ trợ detach()', async () => {
  // Arrange
  const bus = new LmsEventBus();
  const insertedNotifs = [];
  const fakeNotifRepo = { insert: (n) => insertedNotifs.push(n) };
  const notifObserver = new NotificationObserver(fakeNotifRepo, () => `ntf-${insertedNotifs.length + 1}`);

  const uiEvents = [];
  const uiObserver = new UiSyncObserver((evt) => uiEvents.push(evt));

  bus.attach(notifObserver);
  const detachUi = bus.attach(uiObserver);

  // Act 1: Cả 2 ConcreteObserver cùng nhận sự kiện
  await bus.notify({
    type: 'ASSESSMENT_PUBLISHED',
    senderId: 'gv-1',
    recipientIds: ['hv-1', 'hv-2'],
    classId: 'cls-1',
    assessmentTitle: 'Midterm IELTS',
    dueAtDisplay: '20/11/2026',
  });

  // Act 2: Gỡ UiSyncObserver và phát sự kiện lần 2
  detachUi();
  await bus.notify({
    type: 'CERTIFICATE_ISSUED',
    recipientId: 'hv-1',
    certCode: 'LEX-01',
    courseName: 'IELTS 6.5',
  });

  // Assert
  assert.equal(bus.subscriberCount, 1);
  assert.equal(insertedNotifs.length, 3);
  assert.equal(insertedNotifs[0].type, NotificationType.ASSESSMENT);
  assert.equal(insertedNotifs[2].type, NotificationType.CERTIFICATE);
  assert.equal(uiEvents.length, 1);
});

test('UT-12: AuthService đăng nhập bằng SĐT (+84/0), mật khẩu băm, hạn phiên 120 phút và đồng bộ email khi đổi SĐT', async () => {
  // Arrange
  let currentTime = new Date('2026-12-01T08:00:00.000Z');
  const student = createUserEntity({
    id: 'u-st',
    email: '0987654321@noreply.internal',
    phone: '0987654321',
    fullName: 'Học Viên Test',
    role: UserRole.STUDENT,
    passwordHash: DEMO_HASH,
  });
  const stubUserRepo = {
    findAll: () => [student],
    findById: (id) => (id === 'u-st' ? student : null),
    update: () => student,
  };
  const authService = new AuthService({
    userRepo: stubUserRepo,
    clock: () => currentTime,
    emailConfig: { domain: 'noreply.internal' },
  });

  // Act & Assert 1: Sai mật khẩu & sai định dạng SĐT
  await assert.rejects(() => authService.login('0987654321', 'WrongPass'), AuthorizationError);
  await assert.rejects(() => authService.login('12345', 'Lexis@123456'), ValidationError);

  // Act & Assert 2: Đúng mật khẩu (nhận cả +84) & kiểm tra hết hạn sau 120 phút
  const session = await authService.login('+84 987 654 321', 'Lexis@123456');
  assert.equal(session.user.phone, '0987654321');
  assert.equal(authService.isSessionExpired(session), false);
  currentTime = new Date('2026-12-01T10:00:00.000Z');
  assert.equal(authService.isSessionExpired(session), true);

  // Act & Assert 3: Đổi SĐT đồng bộ luôn email nội bộ Supabase Auth & đổi mật khẩu
  const updated = await authService.updatePersonalProfile('u-st', { phone: '0911222333' });
  assert.equal(updated.phone, '0911222333');
  assert.equal(updated.email, '0911222333@noreply.internal');
  await authService.changePassword('u-st', 'Lexis@123456', 'NewStrong@2026', 'NewStrong@2026');
  const relogin = await authService.login('0911222333', 'NewStrong@2026');
  assert.equal(relogin.user.email, '0911222333@noreply.internal');
});

test('UT-13: UserService kiểm tra RBAC Admin, trùng SĐT, đồng bộ email nội bộ và chặn Admin tự khóa chính mình', async () => {
  // Arrange
  const admin = createUserEntity({
    id: 'ad-1',
    email: '0901000001@noreply.internal',
    phone: '0901000001',
    fullName: 'Admin',
    role: UserRole.ADMIN,
    passwordHash: DEMO_HASH,
  }).toPublicDTO();
  const teacher = createUserEntity({
    id: 'gv-1',
    email: '0901000002@noreply.internal',
    phone: '0901000002',
    fullName: 'Teacher',
    role: UserRole.TEACHER,
    passwordHash: DEMO_HASH,
  }).toPublicDTO();
  const usersStore = [
    createUserEntity({
      id: 'ad-1',
      email: '0901000001@noreply.internal',
      phone: '0901000001',
      fullName: 'Admin',
      role: UserRole.ADMIN,
      passwordHash: DEMO_HASH,
    }),
  ];
  const stubUserRepo = {
    findAll: () => usersStore,
    findById: (id) => usersStore.find((u) => u.id === id) || null,
    insert: (e) => { usersStore.push(e); return e; },
    update: (e) => e,
  };
  const userService = new UserService({
    userRepo: stubUserRepo,
    idGenerator: () => 'u-new',
    emailConfig: { domain: 'noreply.internal' },
  });

  // Act & Assert
  await assert.rejects(() => userService.listUsers(teacher), AuthorizationError);
  await assert.rejects(
    () => userService.createUser(admin, { phone: '0901000001', fullName: 'Dup', role: UserRole.STUDENT, initialPassword: 'Password123' }),
    BusinessRuleError
  );
  const created = await userService.createUser(admin, {
    phone: '+84 902 333 444',
    fullName: 'New Student',
    role: UserRole.STUDENT,
    initialPassword: 'Password123',
  });
  assert.equal(created.phone, '0902333444');
  assert.equal(created.email, '0902333444@noreply.internal');
  await assert.rejects(() => userService.toggleAccountStatus(admin, 'ad-1'), BusinessRuleError);
  await assert.rejects(() => userService.updateUser(admin, 'ad-1', { role: UserRole.TEACHER }), BusinessRuleError);
});

test('UT-14: AcademicService chặn mở lớp từ khóa ARCHIVED và chặn gán người dùng không phải Giảng viên', async () => {
  // Arrange
  const admin = createUserEntity({ id: 'ad-1', email: 'ad@lexis.vn', fullName: 'Admin', role: UserRole.ADMIN, passwordHash: DEMO_HASH }).toPublicDTO();
  const archivedCourse = new Course({
    id: 'c-arch',
    code: 'OLD-101',
    name: 'Old Course',
    outputStandard: 'B1',
    minScore: 5.0,
    status: CourseStatus.ARCHIVED,
  });
  const openCourse = new Course({
    id: 'c-open',
    code: 'NEW-101',
    name: 'New Course',
    outputStandard: 'B2',
    minScore: 6.5,
    status: CourseStatus.OPEN,
  });
  const studentEntity = createUserEntity({ id: 'hv-1', email: 'hv@lexis.vn', fullName: 'HV', role: UserRole.STUDENT, passwordHash: DEMO_HASH });

  const service = new AcademicService({
    courseRepo: { findById: (id) => (id === 'c-arch' ? archivedCourse : openCourse), findAll: () => [archivedCourse, openCourse] },
    classRepo: { findAll: () => [], insert: (c) => c },
    enrollmentRepo: { findAll: () => [] },
    userRepo: { findById: () => studentEntity, findAll: () => [studentEntity] },
    unitOfWork: { runInTransaction: async (fn) => await fn() },
    eventBus: { notify: async () => {} },
  });

  // Act & Assert
  await assert.rejects(
    () =>
      service.createClass(admin, {
        courseId: 'c-arch',
        teacherId: 'hv-1',
        classCode: 'CLS-01',
        className: 'Lớp sai khóa',
        startDate: '2026-10-01',
        endDate: '2026-12-01',
      }),
    BusinessRuleError
  );
  await assert.rejects(
    () =>
      service.createClass(admin, {
        courseId: 'c-open',
        teacherId: 'hv-1',
        classCode: 'CLS-02',
        className: 'Lớp sai GV',
        startDate: '2026-10-01',
        endDate: '2026-12-01',
      }),
    BusinessRuleError
  );
});

test('UT-15: BaseUser.generateStructuredGmail chuẩn hóa tiếng Việt có dấu, đ/Đ và chống trùng email', () => {
  // Arrange
  const existing = ['lexisedu.gv.dovananh@gmail.com'];

  // Act
  const first = BaseUser.generateStructuredGmail('Đỗ Vân Anh', UserRole.TEACHER, []);
  const second = BaseUser.generateStructuredGmail('Đỗ Vân Anh', UserRole.TEACHER, existing);

  // Assert
  assert.equal(first, 'lexisedu.gv.dovananh@gmail.com');
  assert.equal(second, 'lexisedu.gv.dovananh2@gmail.com');
});

test('UT-16: Assessment ràng buộc isFinalExam cho QUIZ_EXAM, maxViolations 1..10 và chỉ 1 Kỳ thi cuối kỳ/lớp', async () => {
  // Arrange & Act & Assert 1: HOMEWORK không được gắn cờ isFinalExam
  assert.throws(
    () =>
      new Assessment({
        id: 'a-err-1',
        classId: 'cls-1',
        createdBy: 'gv-1',
        title: 'BT gắn sai cờ cuối kỳ',
        type: AssessmentType.HOMEWORK,
        dueAt: '2026-12-20T00:00:00.000Z',
        isFinalExam: true,
      }),
    ValidationError
  );

  // Act & Assert 2: maxViolations ngoài biên [1..10]
  assert.throws(
    () =>
      new Assessment({
        id: 'a-err-2',
        classId: 'cls-1',
        createdBy: 'gv-1',
        title: 'Đề sai ngưỡng',
        type: AssessmentType.QUIZ_EXAM,
        durationMin: 60,
        dueAt: '2026-12-20T00:00:00.000Z',
        isProctored: true,
        maxViolations: 0,
      }),
    ValidationError
  );

  // Act & Assert 3: AssessmentService chặn tạo Kỳ thi cuối kỳ thứ 2 trong cùng lớp
  const teacher = createUserEntity({ id: 'gv-1', email: 'gv@gmail.com', fullName: 'GV', role: UserRole.TEACHER, passwordHash: DEMO_HASH }).toPublicDTO();
  const existingFinal = new Assessment({
    id: 'a-fin',
    classId: 'cls-1',
    createdBy: 'gv-1',
    title: 'Thi cuối kỳ 1',
    type: AssessmentType.QUIZ_EXAM,
    durationMin: 90,
    dueAt: '2026-12-20T00:00:00.000Z',
    isProctored: true,
    isFinalExam: true,
  });
  const asmService = new AssessmentService({
    assessmentRepo: { findAll: () => [existingFinal] },
    submissionRepo: { findAll: () => [] },
    violationRepo: { findAll: () => [] },
    resultRepo: { findAll: () => [] },
    discussionRepo: { findAll: () => [] },
    classRepo: { findById: () => new LmsClass({ id: 'cls-1', courseId: 'c-1', teacherId: 'gv-1', classCode: 'K12-01', className: 'Lop K1', startDate: '2026-09-01', endDate: '2026-12-30' }) },
    enrollmentRepo: { findAll: () => [] },
    userRepo: { findAll: () => [] },
    unitOfWork: { runInTransaction: async (fn) => await fn() },
    eventBus: { notify: async () => {} },
  });

  await assert.rejects(
    () =>
      asmService.createAssessment(teacher, {
        classId: 'cls-1',
        title: 'Thi cuối kỳ thứ 2',
        type: AssessmentType.QUIZ_EXAM,
        durationMin: 90,
        dueAt: '2026-12-25T00:00:00.000Z',
        isProctored: true,
        isFinalExam: true,
      }),
    BusinessRuleError
  );

  // Act & Assert 4: AssessmentService chặn nộp bài tập khi quá hạn dueAt
  const student = createUserEntity({ id: 'hv-1', email: 'hv@gmail.com', fullName: 'HV', role: UserRole.STUDENT, passwordHash: DEMO_HASH }).toPublicDTO();
  const hwOverdue = new Assessment({
    id: 'a-hw-1',
    classId: 'cls-1',
    createdBy: 'gv-1',
    title: 'Bài tập quá hạn',
    type: AssessmentType.HOMEWORK,
    dueAt: '2026-12-20T00:00:00.000Z',
  });
  const lateService = new AssessmentService({
    assessmentRepo: { findById: () => hwOverdue },
    submissionRepo: { findAll: () => [] },
    violationRepo: { findAll: () => [] },
    resultRepo: { findAll: () => [] },
    discussionRepo: { findAll: () => [] },
    classRepo: { findById: () => null },
    enrollmentRepo: { findAll: () => [new Enrollment({ id: 'enr-1', classId: 'cls-1', studentId: 'hv-1', status: EnrollmentStatus.STUDYING })] },
    userRepo: { findAll: () => [] },
    unitOfWork: { runInTransaction: async (fn) => await fn() },
    eventBus: { notify: async () => {} },
    clock: () => new Date('2026-12-25T00:00:00.000Z'),
  });
  await assert.rejects(
    () => lateService.submitHomework(student, { assessmentId: 'a-hw-1', content: 'Late answer' }),
    BusinessRuleError
  );

  // Act & Assert 5: AssessmentService dùng defaultMaxViolations được inject khi payload không truyền maxViolations
  const insertedAssessments = [];
  const defaultCfgService = new AssessmentService({
    assessmentRepo: { findAll: () => [], insert: async (a) => { insertedAssessments.push(a); return a; } },
    submissionRepo: { findAll: () => [] },
    violationRepo: { findAll: () => [] },
    resultRepo: { findAll: () => [] },
    discussionRepo: { findAll: () => [] },
    classRepo: { findById: () => new LmsClass({ id: 'cls-1', courseId: 'c-1', teacherId: 'gv-1', classCode: 'K12-01', className: 'Lop K1', startDate: '2026-09-01', endDate: '2026-12-30' }) },
    enrollmentRepo: { findAll: () => [] },
    userRepo: { findAll: () => [] },
    unitOfWork: { runInTransaction: async (fn) => await fn() },
    eventBus: { notify: async () => {} },
    defaultMaxViolations: 5,
  });
  const createdWithDefault = await defaultCfgService.createAssessment(teacher, {
    classId: 'cls-1',
    title: 'Quiz dùng ngưỡng mặc định',
    type: AssessmentType.QUIZ_EXAM,
    durationMin: 45,
    dueAt: '2026-12-28T00:00:00.000Z',
    isProctored: true,
  });
  assert.equal(createdWithDefault.maxViolations, 5);
  assert.equal(insertedAssessments[0].maxViolations, 5);
});

test('UT-17: NotificationService.canDelete thực thi đúng RLS: HV xóa tin nhận, GV xóa tin mình gửi, Admin xóa mọi tin', () => {
  // Arrange
  const admin = { id: 'ad-1', role: UserRole.ADMIN };
  const teacher = { id: 'gv-1', role: UserRole.TEACHER };
  const student = { id: 'hv-1', role: UserRole.STUDENT };

  const adminToTeacher = { id: 'n-1', senderId: 'ad-1', recipientId: 'gv-1' };
  const teacherToStudent = { id: 'n-2', senderId: 'gv-1', recipientId: 'hv-1' };

  // Assert
  assert.equal(NotificationService.canDelete(admin, adminToTeacher), true);
  assert.equal(NotificationService.canDelete(teacher, adminToTeacher), false);
  assert.equal(NotificationService.canDelete(teacher, teacherToStudent), true);
  assert.equal(NotificationService.canDelete(student, teacherToStudent), true);
  assert.equal(NotificationService.canDelete(student, adminToTeacher), false);
});

test('UT-18: ReportService.formatCsvUtf8Bom sinh BOM UTF-8 và thoát dấu ngoặc kép đúng chuẩn RFC 4180', () => {
  // Arrange
  const headers = ['Học viên', 'Nhận xét'];
  const rows = [['Lê Hoàng Nam', 'Cần lưu ý từ "However"']];

  // Act
  const csv = ReportService.formatCsvUtf8Bom(headers, rows);

  // Assert
  assert.ok(csv.startsWith('\uFEFF"Học viên","Nhận xét"'));
  assert.ok(csv.includes('"Lê Hoàng Nam","Cần lưu ý từ ""However"""'));
});

test('UT-19: svgCharts dựng biểu đồ Radar 4 kỹ năng, Cột nhóm theo lớp và Cột ngang KPI an toàn XSS & rỗng', () => {
  // Act
  const radar = renderRadar4SkillsSvg({ listening: 7.0, speaking: 6.5, reading: 7.5, writing: 6.0 });
  const grouped = renderGroupedBarChartSvg([
    { classCode: 'IELTS-65-K12', avgLessonPercent: 80, completionRatePercent: 50 },
  ]);
  const groupedEmpty = renderGroupedBarChartSvg([]);
  const horiz = renderHorizontalBarChartSvg(
    [{ label: 'IELTS-65-K12', subLabel: '<script>Trần Thu Hà</script>', value: 40, detailText: '2/5 đề' }],
    { maxValue: 100, unit: '%', targetValue: 100 }
  );

  // Assert
  assert.ok(radar.includes('<svg') && radar.includes('Reading (7.5)') && radar.includes('Speaking (6.5)'));
  assert.ok(grouped.includes('IELTS-65-K12') && grouped.includes('80%') && grouped.includes('50%'));
  assert.ok(groupedEmpty.includes('Chưa có dữ liệu'));
  assert.ok(horiz.includes('<svg') && horiz.includes('&lt;script&gt;Trần Thu Hà&lt;/script&gt;') && horiz.includes('40%'));
});

test('UT-20: F36 & F38 — APP_CONFIG deep-freeze, default storageKey v2, close(), createAppContainer(null) và LessonProgress.markAccessed()', () => {
  // F36: APP_CONFIG chỉ đọc ở mọi cấp lồng nhau
  assert.ok(Object.isFrozen(APP_CONFIG));
  assert.ok(Object.isFrozen(APP_CONFIG.exam));
  assert.throws(() => { APP_CONFIG.exam.defaultMaxViolations = 99; }, TypeError);

  // F36: MockDataStore mặc định dùng key v2 và close() an toàn khi gọi lặp
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  const store = new MockDataStore({ storage });
  assert.ok(storage.getItem('lexisedu_lms_mock_db_v2'));
  assert.equal(storage.getItem('lexisedu_lms_mock_db_v1'), null);
  store.close();
  store.close();

  // F36: createAppContainer(null) không lỗi TypeError destructuring
  const container = createAppContainer(null);
  assert.ok(container.services.authService);
  container.dataStore?.close();

  // F38: LessonProgress.markAccessed chỉ cập nhật mốc truy cập, giữ isCompleted = false
  const progress = new LessonProgress({
    id: 'prg-acc-1',
    enrollmentId: 'enr-1',
    lessonId: 'les-1',
    isCompleted: false,
    completedAt: null,
    lastAccessedAt: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
  });
  progress.markAccessed('2026-12-20T09:30:00.000Z');
  assert.equal(progress.isCompleted, false);
  assert.equal(progress.completedAt, null);
  assert.equal(progress.lastAccessedAt, '2026-12-20T09:30:00.000Z');
  assert.equal(progress.updatedAt, '2026-12-20T09:30:00.000Z');
});

test('UT-21: Batch 1 HIGH — F2 AssessmentResult, F3 Course.minScore, F4 CamelCaseDtoAdapter 14 bảng & F6 MockDataStore initialData', () => {
  // F2: chuỗi rỗng -> null (không ép thành 0), chặn cả 4 kỹ năng null
  const partialRes = new AssessmentResult({
    id: 'res-f2',
    submissionId: 'sub-f2',
    gradedBy: 'gv-1',
    listeningScore: '',
    speakingScore: 8,
    readingScore: '   ',
    writingScore: null,
  });
  assert.equal(partialRes.listeningScore, null);
  assert.equal(partialRes.readingScore, null);
  assert.equal(partialRes.getAverageScore(), 8);
  assert.throws(
    () => new AssessmentResult({ id: 'res-empty', submissionId: 'sub-f2', gradedBy: 'gv-1', listeningScore: '', speakingScore: null }),
    ValidationError
  );
  assert.throws(() => partialRes.reviseScores({ speakingScore: '' }), ValidationError);

  // F3: Course.minScore chặn null / '' / '   ' / false nhưng vẫn cho phép 0
  for (const badScore of [null, undefined, '', '   ', false, true, 'abc']) {
    assert.throws(
      () => new Course({ id: 'c-f3', code: 'ENG-101', name: 'Test Course', outputStandard: 'B1', minScore: badScore }),
      ValidationError
    );
  }
  const zeroCourse = new Course({ id: 'c-zero', code: 'ENG-100', name: 'Zero Course', outputStandard: 'A1', minScore: 0 });
  assert.equal(zeroCourse.minScore, 0);

  // F4: CamelCaseDtoAdapter round-trip users giữ passwordHash & map đủ các bảng mới
  const camelAdapter = new CamelCaseDtoAdapter();
  const userEntity = createUserEntity({
    id: 'u-f4',
    email: 'f4@lexis.vn',
    fullName: 'User F4',
    role: UserRole.TEACHER,
    passwordHash: DEMO_HASH,
  });
  const rawUser = camelAdapter.adaptEntityToRaw('users', userEntity);
  assert.equal(rawUser.passwordHash, DEMO_HASH);
  assert.equal(camelAdapter.adaptRowToDomain('users', rawUser).passwordHash, DEMO_HASH);
  const asm = camelAdapter.adaptRowToDomain('assessments', {
    id: 'asm-f4',
    classId: 'cls-1',
    createdBy: 'gv-1',
    title: 'Quiz F4',
    type: AssessmentType.HOMEWORK,
    dueAt: '2026-12-30T00:00:00.000Z',
  });
  assert.equal(camelAdapter.adaptEntityToRaw('assessments', asm).title, 'Quiz F4');

  // F6: initialData không bị storage cũ ghi đè ở lần getTable() đầu; JSON không phải object bị bỏ qua
  const mem = new Map([['lexisedu_lms_mock_db_v2', JSON.stringify({ courses: [{ id: 'stale' }] })]]);
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  const customStore = new MockDataStore({ storage, initialData: { courses: [{ id: 'fresh' }] } });
  assert.equal(customStore.getTable('courses')[0].id, 'fresh');
  customStore.close();

  mem.set('lexisedu_lms_mock_db_v2', '["not-an-object"]');
  const recoveredStore = new MockDataStore({ storage });
  assert.ok(recoveredStore.getTable('users').length === 12);
  recoveredStore.close();
});

test('UT-22: Verification Gaps F25, F26, F28–F33 (+ F12, F13, F14)', async () => {
  // F25: ResultDiscussion chỉ mở khi submissionStatus === GRADED
  assert.throws(
    () => new ResultDiscussion({ id: 'd-no', resultId: 'r-1', senderId: 'u-1', content: 'Hỏi' }),
    BusinessRuleError
  );
  assert.throws(
    () =>
      new ResultDiscussion({
        id: 'd-sub',
        resultId: 'r-1',
        senderId: 'u-1',
        content: 'Hỏi',
        submissionStatus: SubmissionStatus.SUBMITTED,
      }),
    BusinessRuleError
  );

  // F26: Submission.saveDraft chặn ghi đè khi không còn IN_PROGRESS
  for (const lockedStatus of [SubmissionStatus.SUBMITTED, SubmissionStatus.AUTO_SUBMITTED, SubmissionStatus.GRADED]) {
    const lockedSub = new Submission({ id: `s-${lockedStatus}`, assessmentId: 'a-1', enrollmentId: 'e-1', status: lockedStatus });
    assert.throws(() => lockedSub.saveDraft({ content: 'overwrite' }), BusinessRuleError);
  }

  // F28 + F14: SupabaseJsonAdapter adaptEntityToRaw cho classes, lesson_progress, assessments & JSON lỗi
  const snakeAdapter = new SupabaseJsonAdapter();
  const cls = new LmsClass({ id: 'cls-r', courseId: 'c-1', teacherId: 'gv-1', classCode: 'CLS-R', className: 'Lớp R', startDate: '2026-09-01', endDate: '2026-12-01' });
  assert.equal(snakeAdapter.adaptEntityToRaw('classes', cls).class_code, 'CLS-R');
  const prg = new LessonProgress({ id: 'prg-r', enrollmentId: 'e-1', lessonId: 'l-1', isCompleted: true, completedAt: '2026-10-01T00:00:00.000Z' });
  assert.equal(snakeAdapter.adaptEntityToRaw('lesson_progress', prg).is_completed, true);
  const asm = new Assessment({ id: 'asm-r', classId: 'cls-r', createdBy: 'gv-1', title: 'Đề R', type: AssessmentType.QUIZ_EXAM, durationMin: 60, dueAt: '2026-12-30T00:00:00.000Z', isProctored: true });
  assert.equal(snakeAdapter.adaptEntityToRaw('assessments', asm).duration_min, 60);
  assert.throws(
    () => snakeAdapter.adaptRowToDomain('assessments', { ...snakeAdapter.adaptEntityToRaw('assessments', asm), rubric_json: '{bad-json' }),
    ValidationError
  );
  const fallbackAsm = snakeAdapter.adaptRowToDomain('assessments', { ...snakeAdapter.adaptEntityToRaw('assessments', asm), rubric_json: null });
  assert.equal(fallbackAsm.rubricJson.listening, 25);

  // F29: CamelCaseDtoAdapter round-trip toàn bộ 14 bảng
  const camelAdapter = new CamelCaseDtoAdapter();
  const fixtures = [
    ['users', { id: 'u1', email: 'u1@lexis.vn', fullName: 'User One', role: UserRole.STUDENT, passwordHash: DEMO_HASH }],
    ['courses', { id: 'c1', code: 'ENG-1', name: 'Course 1', outputStandard: 'B1', minScore: 5 }],
    ['classes', { id: 'cl1', courseId: 'c1', teacherId: 'gv1', classCode: 'K01', className: 'Lop 1', startDate: '2026-09-01', endDate: '2026-12-01' }],
    ['enrollments', { id: 'en1', classId: 'cl1', studentId: 'u1' }],
    ['lessons', { id: 'ls1', classId: 'cl1', createdBy: 'gv1', title: 'Lesson 1', orderIndex: 1 }],
    ['materials', { id: 'm1', lessonId: 'ls1', createdBy: 'gv1', title: 'Mat 1', fileType: 'PDF', fileUrl: 'https://cdn.example.com/a.pdf', fileSize: 100 }],
    ['lesson_progress', { id: 'p1', enrollmentId: 'en1', lessonId: 'ls1', isCompleted: false }],
    ['assessments', { id: 'a1', classId: 'cl1', createdBy: 'gv1', title: 'Asm 1', type: AssessmentType.HOMEWORK, dueAt: '2026-12-30T00:00:00.000Z' }],
    ['submissions', { id: 's1', assessmentId: 'a1', enrollmentId: 'en1' }],
    ['exam_violation_logs', { id: 'v1', submissionId: 's1', violationType: ViolationType.TAB_SWITCH }],
    ['assessment_results', { id: 'r1', submissionId: 's1', gradedBy: 'gv1', writingScore: 7 }],
    ['result_discussions', { id: 'd1', resultId: 'r1', senderId: 'u1', content: 'Hoi dap' }],
    ['certificates', { id: 'ce1', enrollmentId: 'en1', certCode: 'LEX-0001', studentNameSnap: 'User One', courseNameSnap: 'Course 1', scoresSnap: { overall: 7 } }],
    ['notifications', { id: 'n1', recipientId: 'u1', title: 'Hello', content: 'World' }],
  ];
  for (const [table, row] of fixtures) {
    const entity = camelAdapter.adaptRowToDomain(table, row);
    const serialized = camelAdapter.adaptEntityToRaw(table, entity);
    assert.equal(serialized.id, row.id, `Round-trip lỗi ở bảng ${table}`);
  }

  // F30: LessonProgress.markCompleted giữ nguyên mốc completedAt ban đầu
  prg.markCompleted('2026-11-11T00:00:00.000Z');
  assert.equal(prg.isCompleted, true);
  assert.equal(prg.completedAt, '2026-10-01T00:00:00.000Z');

  // F31: Lesson.update từng phần và kiểm tra orderIndex nguyên dương
  const lesson = new Lesson({ id: 'ls-u', classId: 'cl1', createdBy: 'gv1', title: 'Unit 1', orderIndex: 1 });
  lesson.update({ orderIndex: 3 });
  assert.equal(lesson.orderIndex, 3);
  assert.equal(lesson.title, 'Unit 1');
  assert.throws(() => lesson.update({ orderIndex: 1.5 }), ValidationError);
  assert.throws(() => lesson.update({ orderIndex: 'abc' }), ValidationError);
  assert.throws(() => lesson.update({ title: 'A' }), ValidationError);

  // F32 + F12: LmsClass.update khóa CLOSED và chặn Invalid Date
  assert.throws(
    () => new LmsClass({ id: 'cl-bad', courseId: 'c1', teacherId: 'gv1', classCode: 'BAD', className: 'Bad Date', startDate: 'not-a-date', endDate: '2026-12-01' }),
    ValidationError
  );
  cls.update({ schedule: 'Thứ 2, 4' });
  assert.equal(cls.schedule, 'Thứ 2, 4');
  assert.throws(() => cls.update({ endDate: '2026-01-01' }), ValidationError);
  cls.setStatus(ClassStatus.CLOSED);
  assert.throws(() => cls.update({ className: 'Đổi tên khi đóng' }), BusinessRuleError);

  // F33 + F13: Assessment.update và durationMin/rubricJson validation
  assert.throws(
    () => new Assessment({ id: 'a-d0', classId: 'cl1', createdBy: 'gv1', title: 'No dur', type: AssessmentType.QUIZ_EXAM, durationMin: 0, dueAt: '2026-12-30T00:00:00.000Z' }),
    ValidationError
  );
  assert.throws(
    () => new Assessment({ id: 'a-rub', classId: 'cl1', createdBy: 'gv1', title: 'Bad rub', type: AssessmentType.HOMEWORK, dueAt: '2026-12-30T00:00:00.000Z', rubricJson: { listening: 50, speaking: 20, reading: 10, writing: 10 } }),
    ValidationError
  );
  asm.update({ durationMin: 75, title: 'Đề R cập nhật' });
  assert.equal(asm.durationMin, 75);
  assert.equal(asm.title, 'Đề R cập nhật');
  assert.throws(() => asm.update({ durationMin: 'abc' }), ValidationError);
});

test('UT-23: Domain & Pattern Guards — F15–F19, F21, F22, F37, F39', async () => {
  // F15: Material chặn URL javascript:, fileSize NaN, fileType lạ; BaseUser chặn avatarUrl javascript:
  assert.throws(
    () => new Material({ id: 'm-xss', lessonId: 'l-1', createdBy: 'gv-1', title: 'Bad', fileType: 'PDF', fileUrl: 'javascript:alert(1)' }),
    ValidationError
  );
  assert.throws(
    () => new Material({ id: 'm-ws', lessonId: 'l-1', createdBy: 'gv-1', title: 'Bad WS', fileType: 'PDF', fileUrl: '   ' }),
    ValidationError
  );
  assert.throws(
    () => new Material({ id: 'm-nan', lessonId: 'l-1', createdBy: 'gv-1', title: 'Bad Size', fileType: 'PDF', fileUrl: 'https://cdn.example.com/a.pdf', fileSize: 'abc' }),
    ValidationError
  );
  assert.throws(
    () => new Material({ id: 'm-type', lessonId: 'l-1', createdBy: 'gv-1', title: 'Bad Type', fileType: 'EXE', fileUrl: 'https://cdn.example.com/a.exe' }),
    ValidationError
  );
  assert.throws(
    () => createUserEntity({ id: 'u-av', email: 'av@lexis.vn', fullName: 'Avatar Bad', role: UserRole.STUDENT, avatarUrl: 'javascript:void(0)' }),
    ValidationError
  );

  // F16: Enrollment chặn COMPLETED -> STUDYING và giữ nguyên completedAt
  const enr = new Enrollment({ id: 'enr-f16', classId: 'c1', studentId: 'u1' });
  enr.transitionStatus(EnrollmentStatus.COMPLETED, '2026-10-10T00:00:00.000Z');
  enr.transitionStatus(EnrollmentStatus.COMPLETED, '2026-12-12T00:00:00.000Z');
  assert.equal(enr.completedAt, '2026-10-10T00:00:00.000Z');
  assert.throws(() => enr.transitionStatus(EnrollmentStatus.STUDYING), BusinessRuleError);

  // F17: Certificate constructor chặn REVOKED thiếu revokeReason/revokedAt
  assert.throws(
    () => new Certificate({ id: 'cert-bad', enrollmentId: 'e1', certCode: 'LEX-BAD', studentNameSnap: 'A', courseNameSnap: 'B', scoresSnap: { overall: 7 }, status: CertificateStatus.REVOKED }),
    ValidationError
  );

  // F19: generateStructuredGmail báo lỗi role lạ; createUserEntity(null) báo ValidationError
  assert.throws(() => BaseUser.generateStructuredGmail('Test', 'UNKNOWN_ROLE'), ValidationError);
  assert.throws(() => createUserEntity(null), ValidationError);

  // F21: NotificationObserver null guard, dedup recipientIds, không dư dấu câu
  const created = [];
  const obs = new NotificationObserver({ insert: async (n) => created.push(n) });
  assert.equal(await obs.update(null), null);
  await obs.update({ type: 'RESULT_GRADED', recipientIds: ['u1', 'u1', 'u2'] });
  assert.equal(created.length, 2);
  assert.equal(created[0].title, 'Đã có điểm bài làm');

  // F22: MockDataStore#persist ném STORAGE_PERSIST_FAILED khi storage đầy
  const failingStorage = {
    getItem: () => null,
    setItem: () => {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    },
    removeItem: () => {},
  };
  assert.throws(
    () => new MockDataStore({ storage: failingStorage }),
    (err) => err instanceof AppError && err.code === 'STORAGE_PERSIST_FAILED'
  );

  // F37: Non-string .trim() ném ValidationError thay vì TypeError; phone whitespace -> null
  assert.throws(() => new Course({ id: 'c-ns', code: 123, name: 'Valid Name', outputStandard: 'B1', minScore: 5 }), ValidationError);
  const wsUser = createUserEntity({ id: 'u-ws', email: 'ws@lexis.vn', fullName: 'Whitespace User', role: UserRole.STUDENT, phone: '   ', avatarUrl: '   ' });
  assert.equal(wsUser.phone, null);
  assert.equal(wsUser.avatarUrl, null);

  // F39: Abstract methods ném AppError NOT_IMPLEMENTED
  await assert.rejects(() => new IReadRepository().findAll(), (e) => e instanceof AppError && e.code === 'NOT_IMPLEMENTED');
  assert.throws(() => new IDataStoreAdapter().adaptRowToDomain('x', {}), (e) => e instanceof AppError && e.code === 'NOT_IMPLEMENTED');
  const baseObs = Object.getPrototypeOf(NotificationObserver.prototype);
  await assert.rejects(() => baseObs.update({}), (e) => e instanceof AppError && e.code === 'NOT_IMPLEMENTED');
});

test('UT-24: parseSchedule / formatSchedule / formatScheduleDisplay chuẩn hóa lịch học chung & độc lập từng thứ (F1.2.2+)', async () => {
  const { parseSchedule, formatSchedule, formatScheduleDisplay, renderScheduleChipsHtml } = await import('../../src/ui/shared/appShell.js');

  assert.deepEqual(parseSchedule('Thứ 2, 4, 6 · 19:00 - 21:00'), {
    days: ['2', '4', '6'],
    startTime: '19:00',
    endTime: '21:00',
    slots: [
      { day: '2', startTime: '19:00', endTime: '21:00' },
      { day: '4', startTime: '19:00', endTime: '21:00' },
      { day: '6', startTime: '19:00', endTime: '21:00' },
    ],
    raw: 'Thứ 2, 4, 6 · 19:00 - 21:00',
  });
  assert.equal(formatScheduleDisplay('T2-4-6 19:00–21:00'), 'Thứ 2, 4, 6 · 19:00 - 21:00');
  assert.equal(formatScheduleDisplay('T6, T2, T4 · 19:00 - 21:00'), 'Thứ 2, 4, 6 · 19:00 - 21:00');
  assert.equal(formatScheduleDisplay('Thứ 7, CN · 08:30 - 11:30'), 'Thứ 7, CN · 08:30 - 11:30');
  assert.equal(formatScheduleDisplay('Chủ nhật 8:00 đến 10:00'), 'CN · 08:00 - 10:00');
  assert.equal(
    formatSchedule({
      slots: [
        { day: '6', startTime: '19:00', endTime: '21:00' },
        { day: '2', startTime: '19:00', endTime: '21:00' },
        { day: 'CN', startTime: '08:30', endTime: '11:30' },
      ],
    }),
    'Thứ 2, 6 · 19:00 - 21:00; CN · 08:30 - 11:30'
  );
  assert.equal(
    formatScheduleDisplay('Thứ 2: 19:00-21:00; Thứ 4: 18:30-20:30; Chủ nhật: 08:30-11:30'),
    'Thứ 2 · 19:00 - 21:00; Thứ 4 · 18:30 - 20:30; CN · 08:30 - 11:30'
  );
  assert.equal(formatSchedule({ days: ['6', '2'], startTime: '18:30', endTime: '20:30' }), 'Thứ 2, 6 · 18:30 - 20:30');
  assert.equal(formatScheduleDisplay('Thứ 2, 4'), 'Thứ 2, 4');
  assert.equal(formatScheduleDisplay('Lịch linh hoạt'), 'Lịch linh hoạt');
  assert.equal(formatScheduleDisplay(''), '');

  const chips = renderScheduleChipsHtml('Thứ 2: 19:00-21:00; Thứ 4: 18:30-20:30');
  assert.ok(chips.includes('T2') && chips.includes('19:00–21:00') && chips.includes('T4') && chips.includes('18:30–20:30'));
  assert.ok(!chips.includes(';'));
  assert.ok(renderScheduleChipsHtml('<script>x</script>').includes('&lt;script&gt;'));
  assert.equal(renderScheduleChipsHtml(''), '');
});
