import test from 'node:test';
import assert from 'node:assert/strict';

import { createAppContainer } from '../../src/appContainer.js';
import { SupabaseClient } from '../../src/dal/supabase/SupabaseClient.js';
import {
  STORAGE_LIMITS,
  buildMaterialStoragePath,
  buildSubmissionStoragePath,
  extensionForAudioMime,
  inferMaterialFileType,
  isAudioFileUrl,
  parseSupabaseStorageUrl,
  resolveDisplayFileUrl,
  sanitizeFileName,
  validateUploadFile,
} from '../../src/ui/shared/storageHelper.js';
import { renderRadar4SkillsSvg, renderStackedDistributionSvg } from '../../src/ui/shared/svgCharts.js';
import { Notification } from '../../src/domain/entities/Notification.js';
import { Certificate } from '../../src/domain/entities/Certificate.js';
import {
  AppError,
  AuthorizationError,
  BusinessRuleError,
  DataModeViolationError,
  ValidationError,
} from '../../src/domain/errors/DomainErrors.js';
import {
  CertificateStatus,
  EnrollmentStatus,
  NotificationType,
  SubmissionStatus,
  UserRole,
  ViolationType,
} from '../../src/domain/enums/LmsEnums.js';

function createInMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('IT-01: Khởi tạo Container nạp đủ >= 60 bản ghi across 14 bảng 3NF với Gmail chuẩn Supabase', async () => {
  // Arrange
  const storage = createInMemoryStorage();

  // Act
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const repoKeys = Object.keys(container.repos);
  const users = await container.repos.users.findAll();
  let totalRows = 0;
  for (const key of repoKeys) {
    totalRows += (await container.repos[key].findAll()).length;
  }

  // Assert
  assert.equal(repoKeys.length, 14);
  assert.ok(totalRows >= 60, `Tổng bản ghi phải >= 60, hiện tại là ${totalRows}`);
  assert.equal(users.length, 12);
  assert.ok(users.every((u) => /^0[0-9]{9,10}$/.test(u.phone)));
  assert.ok(users.every((u) => u.email === `${u.phone}@noreply.internal`));
});

test('IT-02: F1.2.3 Ghi danh đa bảng ACID tạo T04 và tự động phát thông báo C* vào T14 qua Observer', async () => {
  // Arrange
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, academicService, notificationService } = container.services;

  const adminSession = await authService.login('0901234001', 'Lexis@123456');
  const studentSession = await authService.login('0987654005', 'Lexis@123456');
  const beforeUnread = await notificationService.getUnreadCount(studentSession.user);
  const beforeNotifs = (await container.repos.notifications.findAll()).length;

  // Act
  const createdEnrollment = await academicService.enrollStudent(adminSession.user, {
    classId: 'cls-01',
    studentId: studentSession.user.id,
  });

  // Assert
  assert.equal(createdEnrollment.classId, 'cls-01');
  assert.equal(createdEnrollment.studentId, studentSession.user.id);
  assert.equal(createdEnrollment.status, EnrollmentStatus.STUDYING);

  const afterNotifs = (await container.repos.notifications.findAll()).length;
  assert.equal(afterNotifs, beforeNotifs + 1);
  assert.equal(await notificationService.getUnreadCount(studentSession.user), beforeUnread + 1);

  const studentFeed = await notificationService.listForUser(studentSession.user, { filterUnread: true });
  assert.equal(studentFeed[0].type, NotificationType.ENROLLMENT);
  assert.match(studentFeed[0].content, /IELTS-65-K12/);
});

test('IT-03: UnitOfWork Rollback toàn bộ T04 và đảm bảo ACID Isolation khi Observer ném lỗi giữa giao dịch ghi danh', async () => {
  // Arrange
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, academicService } = container.services;
  const adminSession = await authService.login('0901234001', 'Lexis@123456');
  const dbKey = container.config.session.mockDbStorageKey;

  const beforeEnrollmentCount = (await container.repos.enrollments.findAll()).length;
  const beforeNotificationCount = (await container.repos.notifications.findAll()).length;
  let dirtyStorageEnrollmentCount = null;

  const detachFault = container.eventBus.attach({
    async update() {
      const persisted = JSON.parse(storage.getItem(dbKey));
      dirtyStorageEnrollmentCount = persisted.enrollments.length;
      throw new Error('Mô phỏng sự cố mạng khi ghi C* thông báo');
    },
  });

  // Act & Assert
  await assert.rejects(
    () =>
      academicService.enrollStudent(adminSession.user, {
        classId: 'cls-01',
        studentId: 'usr-hv-06',
      }),
    /Mô phỏng sự cố mạng/
  );

  detachFault();
  // Isolation: kho lưu trữ bên ngoài chưa bao giờ thấy bản ghi chưa commit
  assert.equal(dirtyStorageEnrollmentCount, beforeEnrollmentCount);
  assert.equal((await container.repos.enrollments.findAll()).length, beforeEnrollmentCount);
  assert.equal((await container.repos.notifications.findAll()).length, beforeNotificationCount);

  // Durability rollback: khởi tạo lại container từ storage cũng giữ nguyên trạng thái trước transaction
  const reloaded = createAppContainer({ storage, dataSourceMode: 'mock' });
  assert.equal((await reloaded.repos.enrollments.findAll()).length, beforeEnrollmentCount);
  assert.equal((await reloaded.repos.notifications.findAll()).length, beforeNotificationCount);
});

test('IT-04: Phân quyền RBAC End-to-End chặn Giảng viên/Học viên thao tác nghiệp vụ Admin và bảo vệ chế độ 2-2-8-2', async () => {
  // Arrange
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, userService, academicService, notificationService } = container.services;

  const teacherSession = await authService.login('0901234011', 'Lexis@123456');
  const studentSession = await authService.login('0987654001', 'Lexis@123456');

  // Act & Assert
  await assert.rejects(() => userService.listUsers(teacherSession.user), AuthorizationError);
  await assert.rejects(
    () =>
      academicService.createCourse(teacherSession.user, {
        code: 'TEST-101',
        name: 'Test Course',
        outputStandard: 'CEFR B1',
        minScore: 5.0,
      }),
    AuthorizationError
  );
  await assert.rejects(
    () =>
      notificationService.sendToClass(studentSession.user, {
        classId: 'cls-01',
        title: 'Spam',
        content: 'Học viên không được phép gửi thông báo cả lớp',
      }),
    AuthorizationError
  );

  const teacherClasses = await academicService.listClasses(teacherSession.user);
  assert.ok(teacherClasses.every((c) => c.teacherId === teacherSession.user.id));

  await assert.rejects(() => container.repos.classes.deleteById('cls-01'), DataModeViolationError);
  await assert.rejects(() => container.repos.examViolationLogs.deleteById('vio-01'), DataModeViolationError);
});

test('IT-05: Luồng F1.1.1 & F1.1.3 Đăng nhập -> Cập nhật hồ sơ -> Đổi mật khẩu -> Lưu bền vững qua lần tải lại', async () => {
  // Arrange
  const storage = createInMemoryStorage();
  const container1 = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService } = container1.services;

  // Act 1
  const login1 = await authService.login('0987654001', 'Lexis@123456');
  assert.equal(login1.landingRoute, 'pages/f1.2.3-enrollments.html');

  const updatedProfile = await authService.updatePersonalProfile(login1.user.id, {
    fullName: 'Lê Hoàng Nam (Đã cập nhật)',
    phone: '0999888777',
  });
  assert.equal(updatedProfile.phone, '0999888777');
  assert.equal(updatedProfile.email, '0999888777@noreply.internal');

  await authService.changePassword(login1.user.id, 'Lexis@123456', 'Lexis@NewPass99', 'Lexis@NewPass99');

  // Act 2
  const container2 = createAppContainer({ storage, dataSourceMode: 'mock' });

  // Assert
  await assert.rejects(
    () => container2.services.authService.login('0987654001', 'Lexis@NewPass99'),
    AuthorizationError
  );
  await assert.rejects(
    () => container2.services.authService.login('0999888777', 'Lexis@123456'),
    AuthorizationError
  );
  const login2 = await container2.services.authService.login('0999888777', 'Lexis@NewPass99');
  assert.equal(login2.user.fullName, 'Lê Hoàng Nam (Đã cập nhật)');
  assert.equal(login2.user.phone, '0999888777');
  assert.equal(login2.user.email, '0999888777@noreply.internal');
});

test('IT-06: F1.3.1 Xóa có điều kiện bài học (T05) kèm CASCADE T06 và khóa xóa khi có T07', async () => {
  // Arrange
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, learningService } = container.services;
  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;

  // Act & Assert 1: les-01 đã có T07 -> Khóa xóa
  await assert.rejects(() => learningService.deleteLesson(teacher, 'les-01'), BusinessRuleError);

  // Act & Assert 2: Tạo bài học mới + gắn T06 -> Xóa T05 phải xóa kèm T06 trong Transaction
  const createdLesson = await learningService.createLesson(teacher, {
    classId: 'cls-01',
    title: 'Unit 5 Test Cascade',
    description: 'Chưa có tiến độ T07',
    isPublished: false,
  });
  const mat = await learningService.addMaterial(teacher, {
    lessonId: createdLesson.id,
    title: 'Slide Tam.pdf',
    fileType: 'PDF',
    fileUrl: 'https://cdn.lexisedu.local/temp.pdf',
  });

  const deleted = await learningService.deleteLesson(teacher, createdLesson.id);
  assert.equal(deleted, true);
  assert.equal(await container.repos.lessons.findById(createdLesson.id), null);
  assert.equal(await container.repos.materials.findById(mat.id), null);
});

test('IT-07: F1.4.3–F1.4.5 Phòng thi vượt ngưỡng tự nộp (T10), Chấm Speaking Audio + C*, Hỏi đáp CR (T12)', async () => {
  // Arrange
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, assessmentService, notificationService } = container.services;
  const student = (await authService.login('0987654001', 'Lexis@123456')).user;
  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;

  // Act 1: Bắt đầu thi Cuối kỳ asm-03 & lưu bản thu âm Speaking Base64
  const session = await assessmentService.startExamSession(student, 'asm-03');
  await assessmentService.autosaveExamProgress(student, {
    submissionId: session.submission.id,
    content: 'Reading Q1=B | Writing: Clear thesis',
    fileUrl: 'data:audio/wav;base64,UklGRiQAAABXQVZF',
  });

  // Act 2: Gây 3 lần vi phạm T10 -> lần 3 tự động nộp AUTO_SUBMITTED
  const v1 = await assessmentService.recordExamViolation(student, { submissionId: session.submission.id, violationType: ViolationType.TAB_SWITCH });
  const v2 = await assessmentService.recordExamViolation(student, { submissionId: session.submission.id, violationType: ViolationType.WINDOW_BLUR });
  const v3 = await assessmentService.recordExamViolation(student, { submissionId: session.submission.id, violationType: ViolationType.TAB_SWITCH });

  assert.equal(v1.autoSubmitted, false);
  assert.equal(v2.autoSubmitted, false);
  assert.equal(v3.autoSubmitted, true);
  assert.equal(v3.submission.status, SubmissionStatus.AUTO_SUBMITTED);

  // Act 3: Chấm 4 kỹ năng -> C* T14 + Sửa điểm tăng revisionCount
  const beforeNotifIds = new Set((await container.repos.notifications.findAll()).map((n) => n.id));
  const graded1 = await assessmentService.gradeSubmission(teacher, {
    submissionId: session.submission.id,
    listeningScore: 7.0,
    speakingScore: 6.5,
    readingScore: 7.5,
    writingScore: 7.0,
    feedback: 'Speaking phát âm rõ, giữ nhịp tự nhiên.',
  });
  assert.equal(graded1.revisionCount, 0);

  const graded2 = await assessmentService.gradeSubmission(teacher, {
    submissionId: session.submission.id,
    listeningScore: 7.0,
    speakingScore: 7.0,
    readingScore: 7.5,
    writingScore: 7.0,
    feedback: 'Nâng Speaking lên 7.0 sau khi nghe lại bản ghi.',
  });
  assert.equal(graded2.revisionCount, 1);

  const gradedNotifs = (await container.repos.notifications.findAll())
    .filter((n) => !beforeNotifIds.has(n.id) && n.recipientId === student.id && n.type === 'GRADED')
    .sort((a, b) => a.content.localeCompare(b.content));
  assert.equal(gradedNotifs.length, 2);
  assert.ok(gradedNotifs[0].content.includes('Điểm Overall: 7.0/10.'), `Unexpected: ${gradedNotifs[0].content}`);
  assert.ok(
    gradedNotifs[1].content.includes('Điểm Overall: 7.1/10 (cập nhật lần 1).'),
    `Unexpected: ${gradedNotifs[1].content}`
  );

  // Act 4: Hỏi đáp 1-1 trên T12 (CR - cấm xóa) + C* T14
  const msg = await assessmentService.postDiscussionMessage(student, {
    resultId: graded2.id,
    content: 'Em cảm ơn cô đã nghe lại bài Speaking ạ!',
  });
  assert.equal(msg.resultId, graded2.id);
  await assert.rejects(() => container.repos.resultDiscussions.deleteById(msg.id), DataModeViolationError);
  assert.ok((await notificationService.getUnreadCount(student)) >= 2);
});

test('IT-08: F1.4.6 Chứng chỉ Snapshot chỉ Admin xét cấp/thu hồi theo Điểm Kỳ thi cuối kỳ duy nhất', async () => {
  // Arrange
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, certificateService } = container.services;
  const admin = (await authService.login('0901234001', 'Lexis@123456')).user;
  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;
  const studentBao = (await authService.login('0987654007', 'Lexis@123456')).user;
  const studentNam = (await authService.login('0987654001', 'Lexis@123456')).user;

  // Assert 1: Chỉ xét Kỳ thi cuối kỳ -> enr-01 (chỉ có Midterm asm-02, chưa thi Cuối kỳ asm-03) KHÔNG đủ điều kiện
  const candidates = await certificateService.listIssuanceCandidates(admin);
  assert.equal(candidates.some((c) => c.enrollmentId === 'enr-01'), false);
  assert.equal(candidates.some((c) => c.enrollmentId === 'enr-09'), true);

  // Assert 2: Giảng viên bị chặn cấp/thu hồi chứng chỉ (Admin-only)
  await assert.rejects(() => certificateService.issueCertificate(teacher, 'enr-09'), AuthorizationError);
  await assert.rejects(() => certificateService.revokeCertificate(teacher, 'cert-01', 'Không hợp lệ'), AuthorizationError);

  // Act: Admin cấp chứng chỉ cho Trịnh Gia Bảo (enr-09) -> T04 COMPLETED + T13 ISSUED
  const issued = await certificateService.issueCertificate(admin, 'enr-09');
  assert.equal(issued.status, CertificateStatus.ISSUED);
  assert.equal(issued.scoresSnap.overall, 7.3);
  assert.equal((await container.repos.enrollments.findById('enr-09')).status, EnrollmentStatus.COMPLETED);

  // Assert 3: Học viên không được xác thực chứng chỉ của người khác
  await assert.rejects(() => certificateService.verifyByCertCode(studentNam, issued.certCode), AuthorizationError);
  assert.equal((await certificateService.verifyByCertCode(studentBao, issued.certCode)).certCode, issued.certCode);

  // Act & Assert 4: Admin thu hồi chứng chỉ, khóa sửa Snapshot & khóa cấp lại (1 lần duy nhất/ghi danh)
  const revoked = await certificateService.revokeCertificate(admin, issued.id, 'Phát hiện sai sót danh sách phòng thi.');
  assert.equal(revoked.status, CertificateStatus.REVOKED);
  const storedCert = await container.repos.certificates.findById(issued.id);
  assert.throws(() => storedCert.attemptModifySnapshot(), DataModeViolationError);
  const recheck = await certificateService.evaluateEnrollmentEligibility('enr-09');
  assert.equal(recheck.eligible, false);
  assert.match(recheck.reason, /thu hồi/);
  await assert.rejects(() => certificateService.issueCertificate(admin, 'enr-09'), BusinessRuleError);
});

test('IT-09: F1.5.5 Báo cáo Giám sát Giảng dạy tính đúng frm019b (+5 ngày trên bài thực nộp) & frm019c', async () => {
  // Arrange: Mốc thời gian hiện tại giả lập là 2026-12-09
  const storage = createInMemoryStorage();
  const container = createAppContainer({
    storage,
    dataSourceMode: 'mock',
    clock: () => new Date('2026-12-09T12:00:00.000Z'),
  });
  const { authService, reportService } = container.services;
  const admin = (await authService.login('0901234001', 'Lexis@123456')).user;

  // Act
  const kpi = await reportService.getTeachingKpiReport(admin, {
    fromDate: '2026-09-01',
    toDate: '2026-12-31',
  });

  // Đã bỏ chỉ số frm019a (Tỷ lệ bài học có học liệu)
  assert.equal(kpi.frm019a, undefined);

  // Assert frm019b: 5 đề due_at <= 2026-12-09 có bài thực nộp (asm-01, asm-02, asm-04, asm-05, asm-06)
  // Đúng hạn (chấm 100% thực nộp và <= due + 5d): asm-01, asm-06 -> 2/5 = 40%
  assert.equal(kpi.frm019b.totalSubmittedAssessments, 5);
  assert.equal(kpi.frm019b.onTimeCount, 2);
  assert.equal(kpi.frm019b.summaryPercent, 40);

  // Assert frm019c: res-02 (3.5h) và res-03 (6.0h) -> TB = 4.8h
  assert.equal(kpi.frm019c.answeredThreadCount, 2);
  assert.equal(kpi.frm019c.avgResponseHours, 4.8);
});

test('IT-10: F1.5.1 Chính sách xóa RLS trên T14 & F1.1.2 Sinh Gmail chuẩn Supabase tự động', async () => {
  // Arrange
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, userService, notificationService } = container.services;

  const admin = (await authService.login('0901234001', 'Lexis@123456')).user;
  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;
  const student = (await authService.login('0987654001', 'Lexis@123456')).user;

  // Act & Assert 1: Giảng viên KHÔNG được xóa thông báo Admin gửi cho mình (ntf-05), chỉ được xóa thông báo do mình gửi (ntf-02)
  await assert.rejects(() => notificationService.deleteNotification(teacher, 'ntf-05'), AuthorizationError);
  assert.equal(await notificationService.deleteNotification(teacher, 'ntf-02'), true);

  // Act & Assert 2: Học viên được xóa thông báo mình nhận (ntf-01)
  assert.equal(await notificationService.deleteNotification(student, 'ntf-01'), true);

  // Act & Assert 3: Admin kiểm tra hàm ánh xạ email nội bộ thống nhất từ SĐT
  const authEmail = userService.buildAuthEmailForPhone('+84 912 345 678');
  assert.equal(authEmail, '0912345678@noreply.internal');
});

test('IT-11: Thông báo Đã có điểm (GRADED) điều hướng chính xác sang luồng tin nhắn F1.4.5 (resultId)', async () => {
  // Arrange
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, notificationService, assessmentService } = container.services;

  const student = (await authService.login('0987654001', 'Lexis@123456')).user;
  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;

  // Act 1: Kiểm tra thông báo mẫu ntf-03 (Đã có điểm Kiểm tra Giữa kỳ 4 Kỹ năng)
  const studentNotifs = await notificationService.listForUser(student);
  const gradedSample = studentNotifs.find((n) => n.id === 'ntf-03');
  const resolvedSampleId = await assessmentService.findDiscussionResultIdForNotification(student, gradedSample);
  assert.equal(resolvedSampleId, 'res-02');

  // Act 2: Giáo viên chấm một bài khác (asm-03 cho sub-new) -> tạo thông báo GRADED C* -> cũng tìm đúng resultId mới
  const examSession = await assessmentService.startExamSession(student, 'asm-03');
  await assessmentService.submitExamSession(student, {
    submissionId: examSession.submission.id,
    content: 'Final answers',
    autoSubmit: false,
  });
  const newResult = await assessmentService.gradeSubmission(teacher, {
    submissionId: examSession.submission.id,
    listeningScore: 7.5,
    speakingScore: 7.5,
    readingScore: 7.5,
    writingScore: 7.5,
    feedback: 'Xuất sắc kỳ thi cuối kỳ.',
  });

  const latestGradedNotif = (await notificationService.listForUser(student)).find(
    (n) => n.type === NotificationType.GRADED && n.title.includes('Thi Cuối kỳ IELTS 6.5')
  );
  assert.ok(latestGradedNotif);
  assert.equal(
    await assessmentService.findDiscussionResultIdForNotification(student, latestGradedNotif),
    newResult.id
  );
  assert.equal(
    await assessmentService.findDiscussionResultIdForNotification(teacher, latestGradedNotif),
    newResult.id
  );
});

test('IT-12: Đồng bộ Mock giữa 2 tab đang mở — Giảng viên gửi thông báo & tin nhắn T12, Học viên nhận ngay không bị ghi đè', async () => {
  // Arrange: Khởi tạo 2 Container riêng rẽ dùng chung kho lưu trữ (giả lập 2 tab GV và HV cùng mở song song)
  const sharedStorage = createInMemoryStorage();
  const teacherTab = createAppContainer({ storage: sharedStorage, dataSourceMode: 'mock' });
  const studentTab = createAppContainer({ storage: sharedStorage, dataSourceMode: 'mock' });

  const teacher = (await teacherTab.services.authService.login('0901234011', 'Lexis@123456')).user;
  const student = (await studentTab.services.authService.login('0987654001', 'Lexis@123456')).user;
  const beforeUnread = await studentTab.services.notificationService.getUnreadCount(student);

  // Act 1: Bên tab Giảng viên gửi thông báo lớp (F1.5.1) và gửi tin nhắn 1-1 trên res-01 (F1.4.5)
  const sentNotifs = await teacherTab.services.notificationService.sendToClass(teacher, {
    classId: 'cls-01',
    title: 'Nhắc lịch học buổi tối',
    content: 'Các em chuẩn bị bài Reading Unit 4 trước 19h nhé.',
  });
  await teacherTab.services.assessmentService.postDiscussionMessage(teacher, {
    resultId: 'res-01',
    content: 'Cô đã chấm bổ sung phần dẫn chứng cho bài Writing của Nam.',
  });

  // Assert: Tab Học viên đã khởi tạo từ trước tự động đọc được dữ liệu mới qua syncFromStorage()
  assert.equal(sentNotifs.length, 3);
  const studentInbox = await studentTab.services.notificationService.listForUser(student);
  assert.ok(studentInbox.some((n) => n.title === 'Nhắc lịch học buổi tối'));

  const discussionAlert = studentInbox.find(
    (n) => n.type === NotificationType.DISCUSSION && n.title.includes('Bài tập Writing Task 2')
  );
  assert.ok(discussionAlert);
  assert.equal(
    await studentTab.services.assessmentService.findDiscussionResultIdForNotification(student, discussionAlert),
    'res-01'
  );
  assert.equal(await studentTab.services.notificationService.getUnreadCount(student), beforeUnread + 2);

  // Student đánh dấu đã đọc ở tab 2 không được ghi đè mất tin nhắn T12 mới của GV
  await studentTab.services.notificationService.markRead(student, discussionAlert.id);
  const studentThreads = await studentTab.services.assessmentService.listDiscussionThreads(student);
  const res01Thread = studentThreads.find((t) => t.result.id === 'res-01');
  assert.ok(res01Thread.messages.some((m) => m.content.includes('chấm bổ sung phần dẫn chứng')));
});

test('IT-13: Nested Transaction Savepoint chỉ rollback nhánh con lỗi và hoãn persist tới khi transaction ngoài cùng commit', async () => {
  // Arrange
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const dbKey = container.config.session.mockDbStorageKey;
  const beforeCount = (await container.repos.notifications.findAll()).length;

  const outerNotif = new Notification({
    id: 'ntf-outer-savepoint',
    senderId: 'usr-ad-01',
    recipientId: 'usr-hv-01',
    title: 'Outer Transaction',
    content: 'Bản ghi thuộc transaction ngoài cùng phải được giữ lại.',
  });
  const innerNotif = new Notification({
    id: 'ntf-inner-savepoint',
    senderId: 'usr-ad-01',
    recipientId: 'usr-hv-01',
    title: 'Inner Transaction',
    content: 'Bản ghi thuộc transaction con sẽ bị rollback.',
  });

  let storageCountDuringOuter = null;
  let storageCountAfterInnerCatch = null;

  // Act
  await container.unitOfWork.runInTransaction(async () => {
    await container.repos.notifications.insert(outerNotif);
    storageCountDuringOuter = JSON.parse(storage.getItem(dbKey)).notifications.length;

    await assert.rejects(
      () =>
        container.unitOfWork.runInTransaction(async () => {
          await container.repos.notifications.insert(innerNotif);
          throw new Error('Lỗi nhánh con');
        }),
      /Lỗi nhánh con/
    );

    assert.ok(await container.repos.notifications.findById('ntf-outer-savepoint'));
    assert.equal(await container.repos.notifications.findById('ntf-inner-savepoint'), null);
    storageCountAfterInnerCatch = JSON.parse(storage.getItem(dbKey)).notifications.length;
  });

  // Assert
  assert.equal(storageCountDuringOuter, beforeCount);
  assert.equal(storageCountAfterInnerCatch, beforeCount);
  assert.equal((await container.repos.notifications.findAll()).length, beforeCount + 1);

  const reloaded = createAppContainer({ storage, dataSourceMode: 'mock' });
  assert.ok(await reloaded.repos.notifications.findById('ntf-outer-savepoint'));
  assert.equal(await reloaded.repos.notifications.findById('ntf-inner-savepoint'), null);
});

test('IT-14: Composition Root hỗ trợ mode "supabase" khi đủ cấu hình và báo lỗi rõ khi thiếu/sai mode', () => {
  assert.throws(
    () => createAppContainer({ dataSourceMode: 'supabase', supabaseConfig: { url: '', anonKey: '' } }),
    (err) => err instanceof AppError && err.code === 'SUPABASE_CONFIG_MISSING'
  );
  assert.throws(
    () => createAppContainer({ storage: createInMemoryStorage(), dataSourceMode: 'typo' }),
    (err) => err instanceof AppError && err.code === 'UNSUPPORTED_DATA_SOURCE_MODE'
  );
  const supaContainer = createAppContainer({
    dataSourceMode: 'supabase',
    supabaseConfig: { url: 'https://example.supabase.co', anonKey: 'test-anon-key' },
    fetchImpl: async () => new Response('[]', { status: 200 }),
  });
  assert.equal(supaContainer.dataSourceMode, 'supabase');
  assert.ok(supaContainer.supabaseClient);
  assert.ok(supaContainer.rpc);
});

test('IT-16: Tương thích Supabase — Adapter bỏ password_hash & ID không phải UUID, RPC Mapper chuẩn hóa tên trường, AuthService gọi manage-users', async () => {
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/auth/v1/token?grant_type=password')) {
      return new Response(
        JSON.stringify({
          access_token: 'jwt-test-123',
          refresh_token: 'ref-test-123',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: '20000000-0000-4000-8000-000000000001' },
        }),
        { status: 200 }
      );
    }
    if (url.includes('/rest/v1/users?select=*&auth_uid=eq.')) {
      return new Response(
        JSON.stringify([
          {
            id: '10000000-0000-4000-8000-000000000001',
            auth_uid: '20000000-0000-4000-8000-000000000001',
            email: '0901234001@noreply.internal',
            full_name: 'Admin Supabase',
            role: 'ADMIN',
            phone: '0901234001',
            avatar_url: null,
            status: 'ACTIVE',
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ]),
        { status: 200 }
      );
    }
    if (url.endsWith('/functions/v1/manage-users')) {
      return new Response(
        JSON.stringify({
          user: {
            id: '10000000-0000-4000-8000-000000000001',
            auth_uid: '20000000-0000-4000-8000-000000000001',
            email: '0912345678@noreply.internal',
            full_name: 'Admin Updated',
            role: 'ADMIN',
            phone: '0912345678',
            avatar_url: null,
            status: 'ACTIVE',
            created_at: '2026-12-01T00:00:00.000Z',
          },
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/rest/v1/rpc/rpc_record_exam_violation')) {
      return new Response(
        JSON.stringify({
          violation: null,
          total_count: 3,
          max_violations: 3,
          auto_submitted: true,
          submission: {
            id: '30000000-0000-4000-8000-000000000001',
            assessment_id: '40000000-0000-4000-8000-000000000001',
            enrollment_id: '50000000-0000-4000-8000-000000000001',
            content: 'Answers',
            file_url: null,
            started_at: '2026-12-01T08:00:00.000Z',
            submitted_at: '2026-12-01T08:15:00.000Z',
            status: 'AUTO_SUBMITTED',
          },
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/rest/v1/rpc/rpc_grade_submission')) {
      return new Response(
        JSON.stringify({ code: '23514', message: 'Không thể chấm khi thí sinh chưa nộp bài.' }),
        { status: 400 }
      );
    }
    return new Response(JSON.stringify([]), { status: 200 });
  };

  const container = createAppContainer({
    dataSourceMode: 'supabase',
    supabaseConfig: {
      url: 'https://example.supabase.co',
      anonKey: 'test-anon-key',
      syntheticEmail: { domain: 'noreply.internal' },
    },
    fetchImpl: fakeFetch,
  });

  // Adapter: omitPasswordHash + omitNonUuidId
  const mockUser = container.adapter.adaptRowToDomain('users', {
    id: 'usr-not-uuid',
    email: '0901234001@noreply.internal',
    full_name: 'Temp User',
    role: 'STUDENT',
    phone: '0901234001',
    status: 'ACTIVE',
    created_at: '2026-12-01T00:00:00.000Z',
  });
  const remoteRaw = container.adapter.adaptEntityToRaw('users', mockUser, {
    omitPasswordHash: true,
    omitNonUuidId: true,
  });
  assert.equal('password_hash' in remoteRaw, false);
  assert.equal('id' in remoteRaw, false);

  // SupabaseAuthService login + updatePersonalProfile via Edge Function
  const session = await container.services.authService.login('+84 901 234 001', 'AnyPassword1!');
  assert.equal(session.user.phone, '0901234001');
  assert.equal(calls[0].body.email, '0901234001@noreply.internal');

  const updated = await container.services.authService.updatePersonalProfile(session.user.id, {
    fullName: 'Admin Updated',
    phone: '0912345678',
  });
  assert.equal(updated.email, '0912345678@noreply.internal');

  // RpcMapper: normalize rpc_record_exam_violation + map 23514 -> BusinessRuleError
  const vioRes = await container.rpc.recordExamViolation({
    submissionId: '30000000-0000-4000-8000-000000000001',
    violationType: ViolationType.TAB_SWITCH,
  });
  assert.equal(vioRes.log, null);
  assert.equal(vioRes.violationCount, 3);
  assert.equal(vioRes.autoSubmitted, true);

  await assert.rejects(
    () => container.rpc.gradeSubmission({ submissionId: '30000000-0000-4000-8000-000000000001' }),
    BusinessRuleError
  );

  // Supabase Auth 400 invalid_credentials -> AuthorizationError tiếng Việt thân thiện
  const badAuthContainer = createAppContainer({
    dataSourceMode: 'supabase',
    supabaseConfig: { url: 'https://example.supabase.co', anonKey: 'test-anon-key' },
    fetchImpl: async (url) => {
      if (url.includes('/rest/v1/users?select=email')) {
        return new Response(JSON.stringify([{ email: '0901234001@noreply.internal' }]), { status: 200 });
      }
      return new Response(
        JSON.stringify({ code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' }),
        { status: 400 }
      );
    },
  });
  await assert.rejects(
    () => badAuthContainer.services.authService.login('0901234001', 'WrongPass'),
    (err) => err instanceof AuthorizationError && err.message === 'Số điện thoại hoặc mật khẩu không chính xác.'
  );
  await assert.rejects(
    () => badAuthContainer.services.authService.changePassword('10000000-0000-4000-8000-000000000001', 'WrongPass', 'NewPass@2026', 'NewPass@2026'),
    (err) => err instanceof AuthorizationError && err.message === 'Mật khẩu hiện tại không chính xác.'
  );
});

test('IT-17: BLL services ở mode "supabase" điều hướng qua RPC & Edge Function manage-users và không nhân đôi thông báo T14', async () => {
  const hits = [];
  const notifInserts = [];
  const nowIso = '2026-12-20T10:00:00.000Z';
  const ids = {
    admin: '10000000-0000-4000-8000-000000000001',
    teacher: '10000000-0000-4000-8000-000000000002',
    student: '10000000-0000-4000-8000-000000000005',
    course: '20000000-0000-4000-8000-000000000001',
    cls: '30000000-0000-4000-8000-000000000001',
    enr: '40000000-0000-4000-8000-000000000001',
    asm: '50000000-0000-4000-8000-000000000001',
    sub: '60000000-0000-4000-8000-000000000001',
    res: '70000000-0000-4000-8000-000000000001',
    cert: '80000000-0000-4000-8000-000000000001',
  };

  const fakeFetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    hits.push({ url, method, body });

    if (method === 'POST' && url.endsWith('/rest/v1/notifications')) {
      notifInserts.push(body);
      return new Response(JSON.stringify([{ id: '90000000-0000-4000-8000-000000000001', ...body, created_at: nowIso }]), { status: 201 });
    }
    if (url.endsWith('/functions/v1/manage-users')) {
      const phone = body.phone || '0911222333';
      return new Response(JSON.stringify({
        user: {
          id: '10000000-0000-4000-8000-000000000099',
          auth_uid: '99999999-0000-4000-8000-000000000099',
          email: `${phone}@noreply.internal`,
          full_name: body.fullName || 'New User',
          role: body.role || 'STUDENT',
          phone,
          avatar_url: null,
          status: 'ACTIVE',
          created_at: nowIso,
        },
      }), { status: 200 });
    }
    if (url.includes('/rest/v1/users')) {
      return new Response(JSON.stringify([
        { id: ids.admin, email: '0901234001@noreply.internal', full_name: 'Admin', role: 'ADMIN', phone: '0901234001', status: 'ACTIVE', created_at: nowIso },
        { id: ids.student, email: '0987654001@noreply.internal', full_name: 'Student', role: 'STUDENT', phone: '0987654001', status: 'ACTIVE', created_at: nowIso },
      ]), { status: 200 });
    }
    if (url.includes('/rest/v1/enrollments')) {
      return new Response(JSON.stringify([{ id: ids.enr, class_id: ids.cls, student_id: ids.student, enrolled_at: nowIso, status: 'STUDYING', completed_at: null, updated_at: nowIso }]), { status: 200 });
    }
    if (url.includes('/rest/v1/classes')) {
      return new Response(JSON.stringify([{ id: ids.cls, course_id: ids.course, teacher_id: ids.teacher, class_code: 'IELTS-65-K12', class_name: 'IELTS 6.5', start_date: '2026-09-01', end_date: '2026-12-30', status: 'ACTIVE', created_at: nowIso }]), { status: 200 });
    }
    if (url.includes('/rest/v1/courses')) {
      return new Response(JSON.stringify([{ id: ids.course, code: 'IELTS-65', name: 'IELTS 6.5', output_standard: 'Band 6.5', min_score: 6.5, status: 'OPEN', created_at: nowIso }]), { status: 200 });
    }
    if (url.includes('/rest/v1/certificates')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.includes('/rest/v1/lessons') || url.includes('/rest/v1/lesson_progress')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.includes('/rest/v1/assessments')) {
      return new Response(JSON.stringify([{ id: ids.asm, class_id: ids.cls, created_by: ids.teacher, title: 'Final', type: 'QUIZ_EXAM', rubric_json: { listening: 25, speaking: 25, reading: 25, writing: 25 }, duration_min: 90, due_at: '2026-12-30T00:00:00.000Z', is_proctored: true, is_final_exam: true, max_violations: 3, created_at: nowIso }]), { status: 200 });
    }
    if (url.includes('/rest/v1/submissions')) {
      return new Response(JSON.stringify([{ id: ids.sub, assessment_id: ids.asm, enrollment_id: ids.enr, content: 'Ans', file_url: null, started_at: nowIso, submitted_at: nowIso, status: 'GRADED' }]), { status: 200 });
    }
    if (url.includes('/rest/v1/assessment_results')) {
      return new Response(JSON.stringify([{ id: ids.res, submission_id: ids.sub, graded_by: ids.teacher, listening_score: 7.0, speaking_score: 7.0, reading_score: 7.0, writing_score: 7.0, feedback: 'Good', revision_count: 0, graded_at: nowIso, updated_at: nowIso }]), { status: 200 });
    }
    if (url.endsWith('/rest/v1/rpc/rpc_enroll_student')) {
      return new Response(JSON.stringify({ id: ids.enr, class_id: ids.cls, student_id: ids.student, enrolled_at: nowIso, status: 'STUDYING', completed_at: null, updated_at: nowIso }), { status: 200 });
    }
    if (url.endsWith('/rest/v1/rpc/rpc_record_exam_violation')) {
      return new Response(JSON.stringify({ violation: null, total_count: 3, max_violations: 3, auto_submitted: true, submission: { id: ids.sub, assessment_id: ids.asm, enrollment_id: ids.enr, content: 'Ans', file_url: null, started_at: nowIso, submitted_at: nowIso, status: 'AUTO_SUBMITTED' } }), { status: 200 });
    }
    if (url.endsWith('/rest/v1/rpc/rpc_auto_submit_exam')) {
      return new Response(JSON.stringify({ id: ids.sub, assessment_id: ids.asm, enrollment_id: ids.enr, content: 'Final Ans', file_url: null, started_at: nowIso, submitted_at: nowIso, status: 'AUTO_SUBMITTED' }), { status: 200 });
    }
    if (url.endsWith('/rest/v1/rpc/rpc_grade_submission')) {
      return new Response(JSON.stringify({ id: ids.res, submission_id: ids.sub, graded_by: ids.teacher, listening_score: 8, speaking_score: 7, reading_score: 8, writing_score: 7, feedback: 'OK', revision_count: 1, graded_at: nowIso, updated_at: nowIso }), { status: 200 });
    }
    if (url.endsWith('/rest/v1/rpc/rpc_issue_certificate')) {
      return new Response(JSON.stringify({ id: ids.cert, enrollment_id: ids.enr, cert_code: body.p_cert_code, student_name_snap: 'Student', course_name_snap: 'IELTS 6.5', scores_snap: { listening: 7, speaking: 7, reading: 7, writing: 7, overall: 7 }, issued_at: nowIso, status: 'ISSUED', revoke_reason: null, revoked_at: null }), { status: 200 });
    }
    if (url.endsWith('/rest/v1/rpc/rpc_revoke_certificate')) {
      return new Response(JSON.stringify({ id: ids.cert, enrollment_id: ids.enr, cert_code: 'LEX-2026-IELTS6-001', student_name_snap: 'Student', course_name_snap: 'IELTS 6.5', scores_snap: { listening: 7, speaking: 7, reading: 7, writing: 7, overall: 7 }, issued_at: nowIso, status: 'REVOKED', revoke_reason: body.p_reason, revoked_at: nowIso }), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  };

  const container = createAppContainer({
    dataSourceMode: 'supabase',
    supabaseConfig: { url: 'https://example.supabase.co', anonKey: 'test-anon-key' },
    fetchImpl: fakeFetch,
    accessToken: 'jwt-active',
  });
  const admin = { id: ids.admin, role: UserRole.ADMIN };
  const teacher = { id: ids.teacher, role: UserRole.TEACHER };
  const student = { id: ids.student, role: UserRole.STUDENT };

  await container.services.userService.createUser(admin, { phone: '0911222333', fullName: 'Created User', role: UserRole.STUDENT, initialPassword: 'Password123' });
  await container.services.userService.updateUser(admin, ids.student, { phone: '0911222444' });
  await container.services.academicService.enrollStudent(admin, { classId: ids.cls, studentId: ids.student });
  const vio = await container.services.assessmentService.recordExamViolation(student, { submissionId: ids.sub, violationType: ViolationType.TAB_SWITCH });
  const autoSub = await container.services.assessmentService.submitExamSession(student, { submissionId: ids.sub, content: 'Final Ans', autoSubmit: true });
  const graded = await container.services.assessmentService.gradeSubmission(teacher, { submissionId: ids.sub, listeningScore: 8, speakingScore: 7, readingScore: 8, writingScore: 7, feedback: 'OK' });
  const issued = await container.services.certificateService.issueCertificate(admin, ids.enr);
  const revoked = await container.services.certificateService.revokeCertificate(admin, ids.cert, 'Sai sót phòng thi.');

  assert.equal(vio.autoSubmitted, true);
  assert.equal(autoSub.status, SubmissionStatus.AUTO_SUBMITTED);
  assert.equal(graded.revisionCount, 1);
  assert.equal(issued.status, CertificateStatus.ISSUED);
  assert.equal(revoked.status, CertificateStatus.REVOKED);
  // Tất cả 6 RPC/Edge endpoint đều được gọi đúng
  const hitUrls = hits.map((h) => h.url);
  assert.ok(hitUrls.some((u) => u.endsWith('/functions/v1/manage-users')));
  assert.ok(hitUrls.some((u) => u.endsWith('/rest/v1/rpc/rpc_enroll_student')));
  assert.ok(hitUrls.some((u) => u.endsWith('/rest/v1/rpc/rpc_record_exam_violation')));
  assert.ok(hitUrls.some((u) => u.endsWith('/rest/v1/rpc/rpc_auto_submit_exam')));
  assert.ok(hitUrls.some((u) => u.endsWith('/rest/v1/rpc/rpc_grade_submission')));
  assert.ok(hitUrls.some((u) => u.endsWith('/rest/v1/rpc/rpc_issue_certificate')));
  assert.ok(hitUrls.some((u) => u.endsWith('/rest/v1/rpc/rpc_revoke_certificate')));
  // NotificationObserver KHÔNG được ghi trùng thông báo khi persistedByRpc = true
  assert.equal(notifInserts.length, 0);

  // Nhưng sự kiện thường (không có RPC) vẫn phải ghi T14 qua NotificationObserver
  await container.eventBus.notify({
    type: 'DISCUSSION_REPLIED',
    senderId: teacher.id,
    recipientId: student.id,
    classId: ids.cls,
    senderName: 'GV',
    assessmentTitle: 'Final',
    preview: 'Xem lại bài nhé',
  });
  assert.equal(notifInserts.length, 1);
});

test('IT-18: Storage Client & storageHelper upload nhị phân, ký URL riêng tư, xóa tệp và kiểm tra đường dẫn đúng RLS', async () => {
  const requests = [];
  const fakeFetch = async (url, init = {}) => {
    requests.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    if (url.includes('/storage/v1/object/sign/')) {
      return new Response(
        JSON.stringify({ signedURL: '/object/sign/materials/cls-1/123-Slide_Unit_4.pdf?token=abc123' }),
        { status: 200 }
      );
    }
    if (url.includes('/storage/v1/object/materials/') && init.method === 'POST') {
      return new Response(JSON.stringify({ Key: 'materials/cls-1/123-Slide_Unit_4.pdf' }), { status: 200 });
    }
    if (url.endsWith('/storage/v1/object/materials') && init.method === 'DELETE') {
      return new Response(JSON.stringify([{ name: 'cls-1/123-Slide_Unit_4.pdf' }]), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  };

  const client = new SupabaseClient({
    url: 'https://example.supabase.co',
    anonKey: 'anon-key',
    accessToken: 'jwt-teacher',
    fetchImpl: fakeFetch,
  });

  // Kiểm tra sanitize & path convention đúng RLS
  assert.equal(sanitizeFileName('Bài giảng Đề 1 (mới)..pdf'), 'Bai_giang_De_1_moi_.pdf');
  const matPath = buildMaterialStoragePath('30000000-0000-4000-8000-000000000001', 'Slide Unit 4.pdf', 123);
  assert.equal(matPath, '30000000-0000-4000-8000-000000000001/123-Slide_Unit_4.pdf');
  const subPath = buildSubmissionStoragePath(
    '30000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000005',
    'speaking.webm',
    456
  );
  assert.equal(subPath, '30000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000005/456-speaking.webm');

  // Kiểm tra validateUploadFile & MIME helpers
  assert.throws(
    () => validateUploadFile({ size: STORAGE_LIMITS.SUBMISSIONS_MAX_BYTES + 1 }, { maxBytes: STORAGE_LIMITS.SUBMISSIONS_MAX_BYTES }),
    /vượt quá giới hạn/
  );
  assert.equal(inferMaterialFileType({ type: 'application/pdf', name: 'a.pdf' }), 'PDF');
  assert.equal(inferMaterialFileType({ type: 'audio/webm', name: 's.webm' }), 'AUDIO');
  assert.equal(inferMaterialFileType({ type: 'video/mp4', name: 'v.mp4' }), 'VIDEO');
  assert.equal(extensionForAudioMime('audio/webm;codecs=opus'), 'webm');
  assert.equal(extensionForAudioMime('audio/wav'), 'wav');

  // Upload Blob nhị phân (không stringify JSON, cắt ";codecs=opus")
  const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm;codecs=opus' });
  const uploaded = await client.storageUpload('materials', matPath, blob, { contentType: 'audio/webm;codecs=opus' });
  assert.equal(uploaded.contentType, 'audio/webm');
  assert.equal(uploaded.authenticatedUrl, `https://example.supabase.co/storage/v1/object/authenticated/materials/${matPath}`);
  assert.equal(requests[0].headers['Content-Type'], 'audio/webm');
  assert.equal(requests[0].headers['x-upsert'], 'true');
  assert.equal(requests[0].body, blob);

  // Ký URL riêng tư & phát hiện URL âm thanh
  const parsed = parseSupabaseStorageUrl(uploaded.authenticatedUrl);
  assert.deepEqual(parsed, { bucket: 'materials', path: matPath });
  const signed = await resolveDisplayFileUrl({ supabaseClient: client }, uploaded.authenticatedUrl);
  assert.equal(signed, 'https://example.supabase.co/storage/v1/object/sign/materials/cls-1/123-Slide_Unit_4.pdf?token=abc123');
  assert.equal(await resolveDisplayFileUrl({ supabaseClient: client }, 'https://drive.google.com/file/x'), 'https://drive.google.com/file/x');
  assert.equal(isAudioFileUrl('https://example.supabase.co/storage/v1/object/sign/submissions/c/u/1-speaking.webm?token=xyz'), true);
  assert.equal(isAudioFileUrl('https://example.supabase.co/storage/v1/object/authenticated/materials/c/1-slide.pdf'), false);

  // Xóa tệp trên Storage
  await client.storageRemove('materials', [matPath]);
  assert.equal(requests[2].method, 'DELETE');
  assert.deepEqual(JSON.parse(requests[2].body), { prefixes: [matPath] });
});

test('IT-15: Verification Gaps F10, F20, F24, F27, F34 — Ma trận 2-2-8-2, trùng ID, khóa snapshot, seed cert-02, thông báo thu hồi & resetToSeed()', async () => {
  // Arrange
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, certificateService, notificationService } = container.services;
  const admin = (await authService.login('0901234001', 'Lexis@123456')).user;
  const studentNam = (await authService.login('0987654001', 'Lexis@123456')).user;

  // F24: Đủ 8 CRU repo cấm deleteById & 2 CR repo cấm cả update/deleteById qua registry
  const cruRepos = ['users', 'courses', 'classes', 'enrollments', 'lessonProgress', 'submissions', 'assessmentResults', 'certificates'];
  for (const name of cruRepos) {
    await assert.rejects(() => container.repos[name].deleteById('any-id'), DataModeViolationError);
  }
  for (const name of ['examViolationLogs', 'resultDiscussions']) {
    await assert.rejects(() => container.repos[name].update({ id: 'any-id' }), DataModeViolationError);
    await assert.rejects(() => container.repos[name].deleteById('any-id'), DataModeViolationError);
  }

  // F10: Chặn trùng ID và chặn cập nhật trường *_snap trên certificates ở tầng DAL
  const existingUser = await container.repos.users.findById('usr-ad-01');
  await assert.rejects(() => container.repos.users.insert(existingUser), BusinessRuleError);
  const existingCert = await container.repos.certificates.findById('cert-01');
  const tamperedCert = new Certificate({ ...existingCert.toDTO(), scoresSnap: { ...existingCert.scoresSnap, overall: 10 } });
  await assert.rejects(() => container.repos.certificates.update(tamperedCert), DataModeViolationError);

  // F20: Dữ liệu mẫu sub-06 / res-06 / cert-02 nhất quán
  const sub06 = await container.repos.submissions.findById('sub-06');
  const res06 = (await container.repos.assessmentResults.findAll()).find((r) => r.submissionId === 'sub-06');
  const cert02 = await container.repos.certificates.findById('cert-02');
  assert.equal(sub06.status, SubmissionStatus.GRADED);
  assert.ok(res06);
  assert.equal(res06.getAverageScore(), cert02.scoresSnap.overall);

  // F27: Thu hồi chứng chỉ sinh thông báo T14 chứa lý do thu hồi
  const revokeReason = 'Kiểm chứng thông báo thu hồi chứng chỉ T14.';
  await certificateService.revokeCertificate(admin, 'cert-01', revokeReason);
  const namNotifs = await notificationService.listForUser(studentNam);
  assert.ok(
    namNotifs.some(
      (n) => n.type === NotificationType.CERTIFICATE && n.title.includes('Thu hồi') && n.content.includes(revokeReason)
    )
  );

  // F34: resetToSeed() ghi sạch xuống storage và nạp lại container mới thấy bản gốc
  await container.repos.notifications.deleteById('ntf-01');
  assert.equal(await container.repos.notifications.findById('ntf-01'), null);
  container.dataStore.resetToSeed();
  const afterReset = createAppContainer({ storage, dataSourceMode: 'mock' });
  assert.ok(await afterReset.repos.notifications.findById('ntf-01'));
  assert.equal((await afterReset.repos.certificates.findById('cert-01')).status, 'ISSUED');
  container.dataStore.close();
  afterReset.dataStore.close();
});

test('IT-19: F1.5.3 Phân bố năng lực 4 kỹ năng V1 — thống kê mô tả, loại trừ điểm null, lọc classId/assessmentScope, học viên cần hỗ trợ & SVG phân tầng', async () => {
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, reportService } = container.services;
  const admin = (await authService.login('0901234001', 'Lexis@123456')).user;

  // Toàn bộ bài đã chấm (giữ tương thích ngược skillAverages + thêm skillStats/highlights/supportStudents)
  const full = await reportService.getSkillCompetencyReport(admin, {});
  assert.equal(full.skillStats.length, 4);
  assert.ok(full.highlights.strongestSkill);
  assert.ok(full.highlights.weakestSkill);
  assert.equal(full.classBreakdown.length > 0, true);

  for (const s of full.skillStats) {
    const bandSum = s.bands.below5 + s.bands.avg5_64 + s.bands.good65_79 + s.bands.excellent8;
    assert.equal(bandSum, s.count, `Tổng 4 mức phân bố của ${s.shortLabel} phải khớp cỡ mẫu n (không biến null thành 0)`);
    if (s.hasData) {
      assert.ok(s.min <= s.median && s.median <= s.max);
      assert.equal(typeof s.passRatePercent, 'number');
    } else {
      assert.equal(s.median, null);
      assert.equal(s.min, null);
      assert.equal(s.max, null);
    }
  }

  // Kiểm tra supportStudents sắp xếp tăng dần theo điểm yếu nhất
  for (let i = 1; i < full.supportStudents.length; i += 1) {
    assert.ok(full.supportStudents[i - 1].weakestScore <= full.supportStudents[i].weakestScore);
  }

  // Lọc theo kỳ thi cuối kỳ và 1 lớp không tồn tại (ca rỗng — không chia 0 / NaN)
  const finalOnly = await reportService.getSkillCompetencyReport(admin, { assessmentScope: 'FINAL_EXAM' });
  assert.ok(finalOnly.skillAverages.sampleCount <= full.skillAverages.sampleCount);

  const emptyRep = await reportService.getSkillCompetencyReport(admin, { classId: 'cls-non-existent' });
  assert.equal(emptyRep.skillAverages.sampleCount, 0);
  assert.equal(emptyRep.highlights.strongestSkill, null);
  assert.equal(emptyRep.highlights.avgPassRatePercent, 0);
  assert.equal(emptyRep.classBreakdown.length, 0);
  assert.equal(emptyRep.supportStudents.length, 0);
  for (const s of emptyRep.skillStats) {
    assert.equal(s.hasData, false);
    assert.equal(s.count, 0);
    assert.equal(s.median, null);
  }

  // Kiểm tra V2: scopeMeta (mixed vs single course), skillBalance & comparison
  assert.equal(full.scopeMeta.isMixedScope, full.scopeMeta.distinctCourseCount > 1);
  assert.ok(['BALANCED', 'RECEPTIVE_HIGHER', 'PRODUCTIVE_HIGHER', 'INSUFFICIENT_DATA'].includes(full.skillBalance.status));
  assert.equal(typeof full.comparison.prePost.available, 'boolean');

  const firstCourseId = full.classBreakdown[0].courseId;
  const singleCourse = await reportService.getSkillCompetencyReport(admin, { courseId: firstCourseId });
  assert.equal(singleCourse.scopeMeta.isMixedScope, false);
  assert.equal(singleCourse.scopeMeta.distinctCourseCount, 1);

  assert.equal(emptyRep.skillBalance.status, 'INSUFFICIENT_DATA');
  assert.equal(emptyRep.skillBalance.gap, null);
  assert.equal(emptyRep.comparison.prePost.available, false);
  assert.equal(emptyRep.comparison.courseBenchmark, null);

  // Kiểm tra Radar 2 đường (chồng nét đứt + chống XSS label)
  const dualRadar = renderRadar4SkillsSvg(
    { listening: 7, speaking: 6, reading: 8, writing: 6.5 },
    { primaryLabel: 'Lớp <A>', comparison: { label: 'TB <Khóa>', listening: 6.5, speaking: 6.5, reading: 7, writing: 6 } }
  );
  assert.ok(dualRadar.includes('stroke-dasharray="5 3"'));
  assert.ok(dualRadar.includes('&lt;A&gt;') && dualRadar.includes('&lt;Khóa&gt;'));
  assert.ok(!dualRadar.includes('<A>') && !dualRadar.includes('<Khóa>'));

  // Kiểm tra SVG cột chồng an toàn rỗng & dữ liệu thật
  const svg = renderStackedDistributionSvg(full.skillStats);
  assert.ok(svg.includes('<svg') && svg.includes('n='));
  const svgEmpty = renderStackedDistributionSvg(emptyRep.skillStats);
  assert.ok(svgEmpty.includes('Chưa có bài chấm'));
  const svgNull = renderStackedDistributionSvg([]);
  assert.ok(svgNull.includes('Chưa có dữ liệu'));

  // Kiểm tra quyền: Học viên bị chặn truy cập F1.5.3
  const student = (await authService.login('0987654001', 'Lexis@123456')).user;
  await assert.rejects(() => reportService.getSkillCompetencyReport(student), AuthorizationError);

  container.dataStore.close();
});

test('IT-20: SupabaseClient tự động làm mới JWT hết hạn (dedupe đồng thời), ánh xạ lỗi tiếng Việt và gọi onSessionExpired khi refresh thất bại', async () => {
  let refreshCalls = 0;
  let refreshedPayload = null;
  let expiredCalled = 0;
  let selectAttempts = 0;

  // Case 1: 2 request đồng thời cùng gặp 401 PGRST303 "JWT expired" -> chỉ refresh 1 lần rồi tự retry thành công
  const client = new SupabaseClient({
    url: 'https://example.supabase.co',
    anonKey: 'anon-key',
    accessToken: 'old-expired-jwt',
    refreshToken: 'valid-refresh-token',
    onSessionRefreshed: (data) => {
      refreshedPayload = data;
    },
    onSessionExpired: () => {
      expiredCalled += 1;
    },
    fetchImpl: async (url, init) => {
      if (url.includes('grant_type=refresh_token')) {
        refreshCalls += 1;
        await new Promise((r) => setTimeout(r, 10));
        return new Response(
          JSON.stringify({
            access_token: 'fresh-jwt',
            refresh_token: 'fresh-refresh-token',
            expires_at: Math.floor(Date.now() / 1000) + 3600,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      selectAttempts += 1;
      if (init.headers.Authorization === 'Bearer old-expired-jwt') {
        return new Response(
          JSON.stringify({ code: 'PGRST303', message: 'JWT expired' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }
      assert.equal(init.headers.Authorization, 'Bearer fresh-jwt');
      return new Response(JSON.stringify([{ id: 'ok-1' }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  const [r1, r2] = await Promise.all([client.select('users'), client.select('courses')]);
  assert.deepEqual(r1, [{ id: 'ok-1' }]);
  assert.deepEqual(r2, [{ id: 'ok-1' }]);
  assert.equal(refreshCalls, 1);
  assert.equal(selectAttempts, 4);
  assert.equal(client.accessToken, 'fresh-jwt');
  assert.equal(client.refreshToken, 'fresh-refresh-token');
  assert.equal(refreshedPayload.access_token, 'fresh-jwt');
  assert.equal(expiredCalled, 0);

  // Case 2: refresh thất bại -> gọi onSessionExpired và ném lỗi tiếng Việt (không lộ "JWT expired")
  const deadClient = new SupabaseClient({
    url: 'https://example.supabase.co',
    anonKey: 'anon-key',
    accessToken: 'expired-jwt',
    refreshToken: 'revoked-refresh-token',
    onSessionExpired: () => {
      expiredCalled += 1;
    },
    fetchImpl: async (url) => {
      if (url.includes('grant_type=refresh_token')) {
        return new Response(
          JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid Refresh Token' }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ code: 'PGRST303', message: 'JWT expired' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });

  await assert.rejects(
    () => deadClient.select('users'),
    (err) => {
      assert.ok(err instanceof AuthorizationError);
      assert.equal(err.code, 'JWT_EXPIRED');
      assert.equal(err.message, 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
      return true;
    }
  );
  assert.equal(expiredCalled, 1);

  // Case 3: session_not_found -> map tiếng Việt + gọi onSessionExpired; authSignOut dùng scope=local
  let logoutUrl = '';
  let sessionExpiredCalls = 0;
  const revokedClient = new SupabaseClient({
    url: 'https://example.supabase.co',
    anonKey: 'anon-key',
    accessToken: 'revoked-jwt',
    onSessionExpired: () => { sessionExpiredCalls += 1; },
    fetchImpl: async (url) => {
      if (url.includes('/auth/v1/logout')) {
        logoutUrl = url;
        return new Response(null, { status: 204 });
      }
      return new Response(
        JSON.stringify({ error_code: 'session_not_found', msg: 'Session from session_id claim in JWT does not exist' }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });
  await assert.rejects(
    () => revokedClient.authGetUser(),
    (err) => {
      assert.ok(err instanceof AuthorizationError);
      assert.equal(err.code, 'SESSION_NOT_FOUND');
      assert.equal(err.message, 'Phiên đăng nhập không còn hiệu lực. Vui lòng đăng nhập lại.');
      return true;
    }
  );
  assert.equal(sessionExpiredCalls, 1);
  await revokedClient.authSignOut('revoked-jwt');
  assert.ok(logoutUrl.endsWith('/auth/v1/logout?scope=local'));
});

test('IT-21: F1.1.2 Admin đặt lại mật khẩu tài khoản khác (Mock + Edge Function manage-users reset_password, RBAC & self-guard)', async () => {
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, userService } = container.services;
  const admin = (await authService.login('0901234001', 'Lexis@123456')).user;
  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;
  const student = (await authService.login('0987654001', 'Lexis@123456')).user;

  // Non-Admin bị chặn, tự reset chính mình bị chặn (điều hướng F1.1.3), MK ngắn / lệch xác nhận bị chặn
  await assert.rejects(() => userService.resetUserPassword(teacher, student.id, 'NewPass@123', 'NewPass@123'), AuthorizationError);
  await assert.rejects(() => userService.resetUserPassword(student, teacher.id, 'NewPass@123', 'NewPass@123'), AuthorizationError);
  await assert.rejects(() => userService.resetUserPassword(admin, admin.id, 'NewPass@123', 'NewPass@123'), BusinessRuleError);
  await assert.rejects(() => userService.resetUserPassword(admin, teacher.id, 'short', 'short'), ValidationError);
  await assert.rejects(() => userService.resetUserPassword(admin, teacher.id, 'NewPass@123', 'Mismatch@123'), ValidationError);

  // Admin reset thành công cho Giảng viên (Mock mode) -> MK cũ fail, MK mới login OK
  await userService.resetUserPassword(admin, teacher.id, 'TeacherNew@123', 'TeacherNew@123');
  await assert.rejects(() => authService.login('0901234011', 'Lexis@123456'), AuthorizationError);
  const relogin = await authService.login('0901234011', 'TeacherNew@123');
  assert.equal(relogin.user.id, teacher.id);

  // Supabase mode -> gọi đúng Edge Function manage-users với action: 'reset_password'
  const invoked = [];
  const fakeEdgeClient = {
    invokeFunction: async (fnName, payload) => {
      invoked.push({ fnName, payload });
      return { updated: true };
    },
  };
  const { UserService } = await import('../../src/bll/UserService.js');
  const sbUserService = new UserService({ userRepo: container.repos.users, edgeClient: fakeEdgeClient });
  await sbUserService.resetUserPassword(admin, student.id, 'StudentNew@123', 'StudentNew@123');
  assert.deepEqual(invoked, [
    {
      fnName: 'manage-users',
      payload: {
        action: 'reset_password',
        userId: student.id,
        newPassword: 'StudentNew@123',
      },
    },
  ]);

  container.dataStore.close();
});

test('IT-22: F1.2.1 listCourses lọc khóa Đã lưu trữ theo lịch sử giảng dạy/ghi danh của GV & HV', async () => {
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, academicService } = container.services;
  const admin = (await authService.login('0901234001', 'Lexis@123456')).user;
  const teachers = await academicService.listTeachers();
  const students = await academicService.listAvailableStudents();
  const [teacherA, teacherB] = teachers;
  const [studentA, studentB] = students;

  // Tạo 1 khóa mới -> mở lớp với GV A & ghi danh HV A -> lưu trữ khóa đó
  const archivedWithHistory = await academicService.createCourse(admin, {
    code: 'ARCH-HIST',
    name: 'Khóa lưu trữ có lịch sử',
    outputStandard: 'CEFR B1',
    minScore: 6.5,
  });
  const cls = await academicService.createClass(admin, {
    courseId: archivedWithHistory.id,
    teacherId: teacherA.id,
    classCode: 'ARCH-CLS-01',
    className: 'Lớp lưu trữ test',
    startDate: '2026-01-01',
    endDate: '2026-03-01',
  });
  await academicService.enrollStudent(admin, { classId: cls.id, studentId: studentA.id });
  await academicService.toggleCourseArchive(admin, archivedWithHistory.id);

  // Tạo 1 khóa lưu trữ hoàn toàn không liên quan ai
  const archivedUnrelated = await academicService.createCourse(admin, {
    code: 'ARCH-NONE',
    name: 'Khóa lưu trữ không liên quan',
    outputStandard: 'CEFR A2',
    minScore: 5.0,
  });
  await academicService.toggleCourseArchive(admin, archivedUnrelated.id);

  // Admin thấy cả 2 khóa đã lưu trữ
  const adminCodes = (await academicService.listCourses({}, admin)).map((c) => c.code);
  assert.ok(adminCodes.includes('ARCH-HIST') && adminCodes.includes('ARCH-NONE'));

  // GV A & HV A thấy khóa OPEN + ARCH-HIST, nhưng ẩn ARCH-NONE
  const tACodes = (await academicService.listCourses({}, teacherA)).map((c) => c.code);
  const sACodes = (await academicService.listCourses({}, studentA)).map((c) => c.code);
  assert.ok(tACodes.includes('ARCH-HIST') && !tACodes.includes('ARCH-NONE'));
  assert.ok(sACodes.includes('ARCH-HIST') && !sACodes.includes('ARCH-NONE'));

  // GV B & HV B (không tham gia ARCH-HIST) bị ẩn cả 2 khóa đã lưu trữ
  const tBCodes = (await academicService.listCourses({}, teacherB)).map((c) => c.code);
  const sBCodes = (await academicService.listCourses({}, studentB)).map((c) => c.code);
  assert.ok(!tBCodes.includes('ARCH-HIST') && !tBCodes.includes('ARCH-NONE'));
  assert.ok(!sBCodes.includes('ARCH-HIST') && !sBCodes.includes('ARCH-NONE'));

  container.dataStore.close();
});

test('IT-23: SupabaseRealtimeClient nối WebSocket Phoenix Channels, phx_join kèm JWT, đổi token, nhận postgres_changes và ngắt sạch', async () => {
  const { SupabaseRealtimeClient } = await import('../../src/dal/supabase/SupabaseRealtimeClient.js');

  const sockets = [];
  class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      this.listeners = new Map();
      this.closed = false;
      sockets.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    emit(type, evt) {
      (this.listeners.get(type) || []).forEach((fn) => fn(evt));
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.closed = true;
      this.readyState = 3;
      this.emit('close', {});
    }
  }

  const rt = new SupabaseRealtimeClient({
    url: 'https://example.supabase.co',
    anonKey: 'anon-123',
    accessToken: 'jwt-initial',
    tables: ['notifications', 'result_discussions'],
    heartbeatMs: 0,
    WebSocketImpl: MockWebSocket,
  });

  const received = [];
  rt.onChange((evt) => received.push(evt));
  assert.equal(rt.connect(), true);
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].url, 'wss://example.supabase.co/realtime/v1/websocket?apikey=anon-123&vsn=1.0.0');

  // Mở kết nối -> tự gửi phx_join với JWT & đúng 2 bảng
  sockets[0].readyState = 1;
  sockets[0].emit('open', {});
  assert.equal(sockets[0].sent.length, 1);
  assert.equal(sockets[0].sent[0].event, 'phx_join');
  assert.equal(sockets[0].sent[0].payload.access_token, 'jwt-initial');
  assert.deepEqual(
    sockets[0].sent[0].payload.config.postgres_changes.map((x) => x.table),
    ['notifications', 'result_discussions']
  );

  // Xoay vòng JWT -> gửi event access_token
  rt.updateAccessToken('jwt-rotated');
  assert.equal(sockets[0].sent[1].event, 'access_token');
  assert.equal(sockets[0].sent[1].payload.access_token, 'jwt-rotated');

  // Nhận postgres_changes -> chuyển tiếp cho listener
  sockets[0].emit('message', {
    data: JSON.stringify({
      event: 'postgres_changes',
      payload: {
        data: {
          table: 'notifications',
          type: 'INSERT',
          record: { id: 'n-1', recipient_id: 'stu-1', title: 'Ghi danh lớp mới' },
        },
      },
    }),
  });
  assert.equal(received.length, 1);
  assert.equal(received[0].table, 'notifications');
  assert.equal(received[0].changeType, 'INSERT');
  assert.equal(received[0].record.title, 'Ghi danh lớp mới');

  // Ngắt kết nối thủ công -> đóng socket sạch và không tự reconnect
  rt.close();
  assert.equal(sockets[0].closed, true);
  assert.equal(sockets.length, 1);
});

test('IT-24: F1.3.1 Bài học mới mặc định Bản nháp (isPublished=false), chặn trùng orderIndex và reorderLesson tự chuẩn hóa 1..N', async () => {
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, learningService } = container.services;
  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;

  // Mặc định tạo mới ở trạng thái Bản nháp (false)
  const draft = await learningService.createLesson(teacher, {
    classId: 'cls-01',
    title: 'Unit Draft Mặc Định',
  });
  assert.equal(draft.isPublished, false);

  // Chặn tạo mới trùng thứ tự & chặn sửa trùng thứ tự bài khác
  await assert.rejects(
    () => learningService.createLesson(teacher, { classId: 'cls-01', title: 'Unit Trùng', orderIndex: 1 }),
    /Thứ tự bài học 1 đã tồn tại/
  );
  await assert.rejects(
    () => learningService.updateLesson(teacher, draft.id, { orderIndex: 1 }),
    /Thứ tự bài học 1 đã tồn tại/
  );

  // Giả lập 2 bài cũ bị trùng orderIndex=2 -> reorderLesson vẫn hoán đổi & đánh số lại liên tục 1..N
  const rawLessons = container.dataStore.getTable('lessons');
  const cls01Rows = rawLessons.filter((r) => r.class_id === 'cls-01').sort((a, b) => a.order_index - b.order_index);
  cls01Rows[0].order_index = 2;
  cls01Rows[1].order_index = 2;
  container.dataStore.save();

  await learningService.reorderLesson(teacher, cls01Rows[0].id, 'DOWN');
  const after = (await learningService.listLessonsByClass(teacher, 'cls-01')).map((l) => l.orderIndex);
  assert.deepEqual(after, after.map((_, i) => i + 1));
  const afterIds = (await learningService.listLessonsByClass(teacher, 'cls-01')).map((l) => l.id);
  assert.equal(afterIds[0], cls01Rows[1].id);
  assert.equal(afterIds[1], cls01Rows[0].id);

  // Batch saveLessonOrder qua RPC Adapter chỉ gọi 1 lần duy nhất
  let rpcCalls = 0;
  let capturedPayload = null;
  const mockRpc = {
    async reorderLessons(payload) {
      rpcCalls += 1;
      capturedPayload = payload;
      return payload.lessonIds.map((id, i) => ({ id, orderIndex: i + 1 }));
    },
  };
  const { LearningService } = await import('../../src/bll/LearningService.js');
  const svcWithRpc = new LearningService({
    lessonRepo: container.repos.lessons,
    materialRepo: container.repos.materials,
    progressRepo: container.repos.lessonProgress,
    classRepo: container.repos.classes,
    enrollmentRepo: container.repos.enrollments,
    userRepo: container.repos.users,
    unitOfWork: container.unitOfWork,
    rpc: mockRpc,
  });
  const reversed = [...afterIds].reverse();
  const synced = await svcWithRpc.saveLessonOrder(teacher, 'cls-01', reversed);
  assert.equal(rpcCalls, 1);
  assert.deepEqual(capturedPayload, { classId: 'cls-01', lessonIds: reversed });
  assert.deepEqual(synced.map((x) => x.orderIndex), reversed.map((_, i) => i + 1));
});

test('IT-25: BLL insert() trả về bản ghi kèm UUID thật từ repository (sửa lỗi xóa học liệu mat-... trên Supabase)', async () => {
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService } = container.services;
  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;

  const { LearningService } = await import('../../src/bll/LearningService.js');
  const { Lesson, Material } = await import('../../src/domain/entities/Lesson.js');

  const DB_LESSON_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const DB_MAT_UUID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  const stubLessonRepo = {
    async findAll() { return []; },
    async findById(id) {
      return id === DB_LESSON_UUID
        ? new Lesson({ id: DB_LESSON_UUID, classId: 'cls-01', createdBy: teacher.id, title: 'Bài UUID thật', orderIndex: 1 })
        : null;
    },
    async insert(entity) {
      return new Lesson({ ...entity.toDTO(), id: DB_LESSON_UUID });
    },
  };
  const stubMaterialRepo = {
    async insert(entity) {
      return new Material({ ...entity.toDTO(), id: DB_MAT_UUID });
    },
  };

  const svc = new LearningService({
    lessonRepo: stubLessonRepo,
    materialRepo: stubMaterialRepo,
    progressRepo: container.repos.lessonProgress,
    classRepo: container.repos.classes,
    enrollmentRepo: container.repos.enrollments,
    userRepo: container.repos.users,
    unitOfWork: container.unitOfWork,
  });

  const createdLesson = await svc.createLesson(teacher, { classId: 'cls-01', title: 'Bài UUID thật', orderIndex: 1 });
  assert.equal(createdLesson.id, DB_LESSON_UUID);

  const createdMat = await svc.addMaterial(teacher, {
    lessonId: createdLesson.id,
    title: 'Tai lieu UUID.pdf',
    fileType: 'PDF',
    fileUrl: 'https://example.com/a.pdf',
  });
  assert.equal(createdMat.id, DB_MAT_UUID);
});

test('IT-26: F1.3.3 getClassProgressReport đánh giá theo nhịp thời gian & ngưng tương tác (0 báo động giả)', async () => {
  let fakeNow = new Date('2026-12-03T12:00:00.000Z');
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock', clock: () => fakeNow });
  const { authService, academicService, learningService } = container.services;
  const admin = (await authService.login('0901234001', 'Lexis@123456')).user;
  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;
  const stu1 = (await authService.login('0987654001', 'Lexis@123456')).user;

  const cls = await academicService.createClass(admin, {
    courseId: 'crs-01',
    teacherId: 'usr-gv-01',
    classCode: 'PACE-TEST-01',
    className: 'Lớp Kiểm Nhịp Tiến Độ',
    startDate: '2026-12-10',
    endDate: '2027-02-07',
  });
  await academicService.enrollStudent(admin, { classId: cls.id, studentId: 'usr-hv-01' });

  // 1) Chưa có bài xuất bản -> avgPercent=null, needsReminderCount=0
  const emptyRep = await learningService.getClassProgressReport(admin, cls.id);
  assert.equal(emptyRep.metrics.totalPublishedLessons, 0);
  assert.equal(emptyRep.metrics.avgPercent, null);
  assert.equal(emptyRep.metrics.fullCompletedCount, 0);
  assert.equal(emptyRep.metrics.needsReminderCount, 0);
  assert.equal(emptyRep.students[0].percent, null);

  // Tạo 5 bài đã xuất bản
  const createdLessons = [];
  for (let i = 1; i <= 5; i += 1) {
    createdLessons.push(
      await learningService.createLesson(teacher, {
        classId: cls.id,
        title: `Bài ${i}`,
        orderIndex: i,
        isPublished: true,
      })
    );
  }

  // 2) Chưa khai giảng (2026-12-03 < 2026-12-10) -> 0% KHÔNG bị cảnh báo
  const upcomingRep = await learningService.getClassProgressReport(admin, cls.id);
  assert.equal(upcomingRep.metrics.classPhase, 'NOT_STARTED');
  assert.equal(upcomingRep.metrics.needsReminderCount, 0);
  assert.equal(upcomingRep.students[0].paceStatus, 'NOT_STARTED');

  // 3) Tuần 1 (ngày thứ 5, expected ~8%), học 1/5 (20%) -> ĐÚNG NHỊP (không báo đỏ giả như ngưỡng cứng <50%)
  fakeNow = new Date('2026-12-15T12:00:00.000Z');
  await learningService.markLessonCompleted(stu1, {
    enrollmentId: upcomingRep.students[0].enrollmentId,
    lessonId: createdLessons[0].id,
  });
  const week1Rep = await learningService.getClassProgressReport(admin, cls.id);
  assert.equal(week1Rep.students[0].percent, 20);
  assert.equal(week1Rep.students[0].paceStatus, 'ON_TRACK');
  assert.equal(week1Rep.metrics.needsReminderCount, 0);

  // 4) Tuần 7 (ngày thứ 45/60, expected ~75%), hoàn thành 3/5 (60%) mới vừa học hôm qua -> gap -15% đúng biên -> ON_TRACK
  fakeNow = new Date('2027-01-24T12:00:00.000Z');
  await learningService.markLessonCompleted(stu1, {
    enrollmentId: upcomingRep.students[0].enrollmentId,
    lessonId: createdLessons[1].id,
  });
  await learningService.markLessonCompleted(stu1, {
    enrollmentId: upcomingRep.students[0].enrollmentId,
    lessonId: createdLessons[2].id,
  });
  // Tiến thêm 10 ngày không học -> ngưng >= 7 ngày & chậm nhịp -> NEEDS_REMINDER với đủ 2 lý do
  fakeNow = new Date('2027-02-03T12:00:00.000Z');
  const lateRep = await learningService.getClassProgressReport(admin, cls.id);
  assert.equal(lateRep.students[0].paceStatus, 'NEEDS_REMINDER');
  assert.equal(lateRep.students[0].isBehindPace, true);
  assert.equal(lateRep.students[0].isInactive, true);
  assert.equal(lateRep.metrics.needsReminderCount, 1);

  // 5) Hoàn thành 5/5 (100%) dù ngưng 20 ngày -> COMPLETED, không bị nhắc
  await learningService.markLessonCompleted(stu1, {
    enrollmentId: upcomingRep.students[0].enrollmentId,
    lessonId: createdLessons[3].id,
  });
  await learningService.markLessonCompleted(stu1, {
    enrollmentId: upcomingRep.students[0].enrollmentId,
    lessonId: createdLessons[4].id,
  });
  fakeNow = new Date('2027-02-23T12:00:00.000Z');
  const doneRep = await learningService.getClassProgressReport(admin, cls.id);
  assert.equal(doneRep.students[0].paceStatus, 'COMPLETED');
  assert.equal(doneRep.students[0].needsReminder, false);
  assert.equal(doneRep.metrics.needsReminderCount, 0);
});

test('IT-27: F1.4.1 Assessment.attachmentUrl lưu/gỡ tệp đề bài qua Adapter và chặn giao thức không an toàn', async () => {
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, assessmentService } = container.services;
  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;

  await assert.rejects(
    () =>
      assessmentService.createAssessment(teacher, {
        classId: 'cls-01',
        title: 'Đề XSS',
        type: 'HOMEWORK',
        dueAt: '2027-01-10T10:00:00.000Z',
        attachmentUrl: 'javascript:alert(1)',
      }),
    ValidationError
  );

  const created = await assessmentService.createAssessment(teacher, {
    classId: 'cls-01',
    title: 'Đề kèm PDF',
    type: 'HOMEWORK',
    description: 'Dòng 1\nDòng 2',
    attachmentUrl: 'https://example.com/de-bai.pdf',
    dueAt: '2027-01-10T10:00:00.000Z',
  });
  assert.equal(created.attachmentUrl, 'https://example.com/de-bai.pdf');

  const updated = await assessmentService.updateAssessment(teacher, created.id, { attachmentUrl: null });
  assert.equal(updated.attachmentUrl, null);

  // SupabaseJsonAdapter ánh xạ 2 chiều attachment_url <-> attachmentUrl
  const row = container.adapter.adaptEntityToRaw('assessments', await container.repos.assessments.findById(created.id));
  assert.equal('attachment_url' in row, true);
  assert.equal(row.attachment_url, null);
});

test('IT-28: F1.4.1–F1.4.3 chia phần tùy chọn theo kỹ năng (splitBySkills) trong rubric_json + serialize/parse an toàn', async () => {
  const { getAssessmentSkillConfig, serializeSkillSections, parseSkillSections } = await import(
    '../../src/domain/entities/Assessment.js'
  );
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, assessmentService } = container.services;
  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;

  // 1) Không tick chia kỹ năng -> chung 1 phần (activeSkills rỗng)
  const generalHw = await assessmentService.createAssessment(teacher, {
    classId: 'cls-01',
    title: 'Bài tập chung 1 khung',
    type: 'HOMEWORK',
    dueAt: '2027-01-12T10:00:00.000Z',
    rubricJson: { listening: 25, speaking: 25, reading: 25, writing: 25, splitBySkills: false },
  });
  const generalCfg = getAssessmentSkillConfig(generalHw);
  assert.equal(generalCfg.splitBySkills, false);
  assert.deepEqual(generalCfg.activeSkills, []);

  // 2) Tick chia đúng 2 kỹ năng Listening (40%) + Writing (60%)
  const splitExam = await assessmentService.createAssessment(teacher, {
    classId: 'cls-01',
    title: 'Kiểm tra Listening & Writing',
    type: 'QUIZ_EXAM',
    durationMin: 60,
    dueAt: '2027-01-15T10:00:00.000Z',
    rubricJson: { listening: 40, speaking: 0, reading: 0, writing: 60, splitBySkills: true },
  });
  const splitCfg = getAssessmentSkillConfig(splitExam);
  assert.equal(splitCfg.splitBySkills, true);
  assert.deepEqual(
    splitCfg.activeSkills.map((s) => `${s.key}:${s.weight}`),
    ['listening:40', 'writing:60']
  );

  // 3) SupabaseJsonAdapter giữ nguyên splitBySkills hai chiều (không cần cột DB mới)
  const entity = await container.repos.assessments.findById(splitExam.id);
  const raw = container.adapter.adaptEntityToRaw('assessments', entity);
  assert.equal(raw.rubric_json.splitBySkills, true);
  const roundTrip = container.adapter.adaptRowToDomain('assessments', raw);
  assert.equal(getAssessmentSkillConfig(roundTrip).splitBySkills, true);
  assert.equal(getAssessmentSkillConfig(roundTrip).activeSkills.length, 2);

  // 4) serializeSkillSections <-> parseSkillSections bảo toàn nội dung nhiều dòng
  const serialized = serializeSkillSections(splitCfg.activeSkills, {
    listening: '1. 22:00\n2. Central Library',
    writing: 'Line A\n\nLine B',
  });
  const parsed = parseSkillSections(serialized, splitCfg.activeSkills);
  assert.equal(parsed.listening, '1. 22:00\n2. Central Library');
  assert.equal(parsed.writing, 'Line A\n\nLine B');

  // 5) Bản ghi cũ chưa có cờ splitBySkills: QUIZ_EXAM -> true, HOMEWORK -> false
  assert.equal(getAssessmentSkillConfig({ type: 'QUIZ_EXAM', rubricJson: { listening: 25, speaking: 25, reading: 25, writing: 25 } }).splitBySkills, true);
  assert.equal(getAssessmentSkillConfig({ type: 'HOMEWORK', rubricJson: { listening: 0, speaking: 0, reading: 0, writing: 100 } }).splitBySkills, false);

  // 6) Cờ splitBySkills sai kiểu boolean -> ValidationError
  await assert.rejects(
    () =>
      assessmentService.createAssessment(teacher, {
        classId: 'cls-01',
        title: 'Đề cờ lỗi',
        type: 'HOMEWORK',
        dueAt: '2027-01-12T10:00:00.000Z',
        rubricJson: { listening: 25, speaking: 25, reading: 25, writing: 25, splitBySkills: 'yes' },
      }),
    ValidationError
  );
});

test('IT-29: F1.4.2 TC-05 lưu bản nháp giữ trạng thái IN_PROGRESS và cho phép sửa lại', async () => {
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, assessmentService } = container.services;
  const student = (await authService.login('0987654001', 'Lexis@123456')).user;

  const initialDraft = await assessmentService.saveHomeworkDraft(student, {
    assessmentId: 'asm-07',
    content: 'Dàn ý ban đầu',
    fileUrl: null,
  });

  assert.equal(initialDraft.status, SubmissionStatus.IN_PROGRESS);
  assert.equal(initialDraft.content, 'Dàn ý ban đầu');

  const updatedDraft = await assessmentService.saveHomeworkDraft(student, {
    assessmentId: 'asm-07',
    content: 'Dàn ý đã chỉnh sửa',
    fileUrl: 'https://example.com/bai-tap.pdf',
  });

  assert.equal(updatedDraft.status, SubmissionStatus.IN_PROGRESS);
  assert.equal(updatedDraft.content, 'Dàn ý đã chỉnh sửa');
  assert.equal(updatedDraft.fileUrl, 'https://example.com/bai-tap.pdf');

  const savedRow = (await container.repos.submissions.findAll()).find(
    (submission) => submission.assessmentId === 'asm-07'
  );
  assert.equal(savedRow.status, SubmissionStatus.IN_PROGRESS);
  assert.equal(savedRow.content, 'Dàn ý đã chỉnh sửa');
});

test('IT-30: F1.5.3 gửi nhắc nhở nhóm có chọn lọc (sendTargetedReminders) & renderBulletRangeChartSvg', async () => {
  const { renderBulletRangeChartSvg } = await import('../../src/ui/shared/svgCharts.js');
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, notificationService } = container.services;

  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;
  const student = (await authService.login('0987654001', 'Lexis@123456')).user;

  // 1) Học viên bị chặn gửi nhắc nhở nhóm
  await assert.rejects(
    () =>
      notificationService.sendTargetedReminders(student, {
        targets: [{ recipientId: 'usr-hv-02', classId: 'cls-01' }],
        title: 'Thử gửi',
        content: 'Không được phép',
      }),
    AuthorizationError
  );

  // 2) Giảng viên bị chặn gửi cho lớp của giảng viên khác (cls-02)
  await assert.rejects(
    () =>
      notificationService.sendTargetedReminders(teacher, {
        targets: [{ recipientId: 'usr-hv-05', classId: 'cls-02' }],
        title: 'Nhắc ôn tập',
        content: 'Nội dung kiểm tra quyền lớp',
      }),
    AuthorizationError
  );

  // 3) Loại trùng cặp (recipientId, classId) và tạo đúng bản ghi T14 cho lớp phụ trách
  const sent = await notificationService.sendTargetedReminders(teacher, {
    targets: [
      { recipientId: 'usr-hv-01', classId: 'cls-01' },
      { recipientId: 'usr-hv-01', classId: 'cls-01' },
      { recipientId: 'usr-hv-02', classId: 'cls-01' },
    ],
    title: 'Nhắc ôn luyện Speaking',
    content: 'Xem lại nhận xét bài chấm và trao đổi 1–1 nếu cần hỗ trợ.',
  });
  assert.equal(sent.length, 2);
  assert.ok(sent.every((n) => n.type === 'GENERAL' && n.senderId === teacher.id));

  // 4) Bullet/Range SVG vẽ vạch chuẩn, chênh lệch Δ, điểm đối chiếu, xử lý null và thoát XSS
  const svg = renderBulletRangeChartSvg(
    [
      { shortLabel: 'Listening', key: 'listening', hasData: true, avg: 7.0, median: 7.0, min: 6.0, max: 8.0, count: 4, passRatePercent: 75 },
      { shortLabel: 'Speaking', key: 'speaking', hasData: true, avg: 6.0, median: 6.0, min: 5.0, max: 7.0, count: 3, passRatePercent: 33.3 },
      { shortLabel: 'Reading', key: 'reading', hasData: false, avg: 0, median: null, min: null, max: null, count: 0, passRatePercent: 0 },
      { shortLabel: 'Writing', key: 'writing', hasData: true, avg: 6.5, median: 6.5, min: 6.0, max: 7.0, count: 2, passRatePercent: 100 },
    ],
    {
      targetScore: 6.5,
      comparison: { label: '<script>TB</script>', listening: 6.8, speaking: 6.4, reading: 0, writing: 6.2 },
      primaryLabel: 'Lớp K12',
    }
  );
  assert.ok(svg.includes('Chuẩn 6.5'));
  assert.ok(svg.includes('(+0.5)'));
  assert.ok(svg.includes('(-0.5)'));
  assert.ok(svg.includes('TV 7.0'));
  assert.ok(svg.includes('>6.0</text>'));
  assert.ok(svg.includes('>8.0</text>'));
  assert.ok(svg.includes('Chưa có bài chấm'));
  assert.ok(!svg.includes('<script>'));
  assert.ok(svg.includes('&lt;script&gt;TB&lt;/script&gt;'));
});

test('IT-31: F1.5.3 lọc thống nhất nhiều lớp tùy ý (classIds) trên KPI, bảng lớp và danh sách hỗ trợ', async () => {
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, reportService } = container.services;

  const admin = (await authService.login('0901234001', 'Lexis@123456')).user;
  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;

  // 1) Admin chọn tùy ý 2 lớp thuộc 2 khóa khác nhau (cls-01: min 6.5, cls-04: min 7.0)
  const crossCourse = await reportService.getSkillCompetencyReport(admin, {
    classIds: ['cls-01', 'cls-04'],
    assessmentScope: 'ALL',
  });
  assert.deepEqual(
    crossCourse.classBreakdown.map((c) => c.classId).sort(),
    ['cls-01', 'cls-04']
  );
  assert.equal(crossCourse.scopeMeta.isMixedScope, true);
  assert.equal(crossCourse.scopeMeta.hasMixedMinScore, true);
  assert.ok(crossCourse.supportStudents.every((s) => s.classId === 'cls-01' || s.classId === 'cls-04'));

  // 2) Chọn rỗng classIds: [] -> trả về 0 lớp, 0 mẫu, 0 học viên hỗ trợ (không fallback về toàn bộ)
  const emptyRep = await reportService.getSkillCompetencyReport(admin, { classIds: [] });
  assert.equal(emptyRep.classBreakdown.length, 0);
  assert.equal(emptyRep.skillAverages.sampleCount, 0);
  assert.equal(emptyRep.supportStudents.length, 0);

  // 3) Giảng viên truyền kèm cls-02 (không phải lớp mình) -> tự động lọc chỉ giữ lớp mình phụ trách (cls-01)
  const teacherScoped = await reportService.getSkillCompetencyReport(teacher, {
    classIds: ['cls-01', 'cls-02'],
  });
  assert.deepEqual(
    teacherScoped.classBreakdown.map((c) => c.classId),
    ['cls-01']
  );
});

test('IT-32: F1.5.3 đồng bộ công thức Kỹ năng mạnh nhất & cần ưu tiên theo % đạt chuẩn -> avgGap -> TB thô', async () => {
  const storage = createInMemoryStorage();
  const container = createAppContainer({ storage, dataSourceMode: 'mock' });
  const { authService, assessmentService, reportService } = container.services;

  const admin = (await authService.login('0901234001', 'Lexis@123456')).user;
  const teacher = (await authService.login('0901234011', 'Lexis@123456')).user;

  // Cho cls-01 (min 6.5) có Reading = 6.0 (dưới chuẩn!), trong khi Listening đạt 100% và có avgGap cao nhất
  await assessmentService.gradeSubmission(teacher, {
    submissionId: 'sub-03',
    listeningScore: 7.0,
    speakingScore: 6.5,
    readingScore: 6.0,
    writingScore: 6.5,
    feedback: 'Kiểm chứng đồng bộ xếp hạng 4 kỹ năng F1.5.3.',
  });

  const rep = await reportService.getSkillCompetencyReport(admin, {});
  const speaking = rep.skillStats.find((s) => s.key === 'speaking');
  const reading = rep.skillStats.find((s) => s.key === 'reading');
  const strongest = rep.highlights.strongestSkill;
  const weakest = rep.highlights.weakestSkill;

  // Cả 2 thẻ cùng dùng 1 thứ tự xếp hạng: % đạt chuẩn -> avgGap -> TB thô
  assert.ok(reading.avg > speaking.avg);
  assert.equal(speaking.failCount, 0);
  assert.ok(reading.failCount >= 1);
  assert.equal(weakest.key, 'reading');
  assert.equal(weakest.failCount, reading.failCount);
  assert.equal(strongest.passRatePercent, 100);
  assert.ok(strongest.avgGap >= speaking.avgGap);
  assert.ok(typeof strongest.passCount === 'number' && typeof strongest.count === 'number');
});

test('IT-33: F1.1.1 / F1.1.3 công tắc Xác thực 2 lớp (TOTP) riêng cho Admin (Mock + Supabase Auth mocked-fetch)', async () => {
  // 1) Chế độ Mock: bật -> bắt buộc OTP -> sai bị chặn -> đúng lên aal2 -> tắt -> đăng nhập lại 1 bước
  const storage = createInMemoryStorage();
  const mockContainer = createAppContainer({ storage, dataSourceMode: 'mock' });
  const mockAuth = mockContainer.services.authService;

  const adminInitial = await mockAuth.login('0901234001', 'Lexis@123456');
  assert.equal(adminInitial.mfaRequired, false);
  assert.equal(adminInitial.factorId, null);

  const enrolledMock = await mockAuth.enrollMfa({ actorId: adminInitial.user.id });
  assert.ok(enrolledMock.factorId && enrolledMock.secret);
  await assert.rejects(
    () => mockAuth.verifyMfaSetup({ actorId: adminInitial.user.id, factorId: enrolledMock.factorId, code: '000000' }),
    ValidationError
  );
  const setupOk = await mockAuth.verifyMfaSetup({
    actorId: adminInitial.user.id,
    factorId: enrolledMock.factorId,
    code: '123456',
  });
  assert.equal(setupOk.enabled, true);
  assert.equal(setupOk.aal, 'aal2');

  const adminPending = await mockAuth.login('0901234001', 'Lexis@123456');
  assert.equal(adminPending.mfaRequired, true);
  assert.equal(adminPending.factorId, enrolledMock.factorId);

  const teacherLogin = await mockAuth.login('0901234011', 'Lexis@123456');
  assert.equal(teacherLogin.mfaRequired, false);

  await assert.rejects(
    () => mockAuth.verifyMfaLogin({ factorId: adminPending.factorId, code: '999999', pendingSession: adminPending }),
    ValidationError
  );
  const adminVerified = await mockAuth.verifyMfaLogin({
    factorId: adminPending.factorId,
    code: '123456',
    pendingSession: adminPending,
  });
  assert.equal(adminVerified.aal, 'aal2');
  assert.equal(adminVerified.mfaRequired, false);

  await assert.rejects(
    () => mockAuth.disableMfa({ actorId: adminInitial.user.id, factorId: enrolledMock.factorId, code: '111111' }),
    ValidationError
  );
  assert.equal((await mockAuth.getMfaStatus(adminInitial.user.id)).enabled, true);
  await mockAuth.disableMfa({
    actorId: adminInitial.user.id,
    factorId: enrolledMock.factorId,
    code: '123456',
  });
  assert.equal((await mockAuth.login('0901234001', 'Lexis@123456')).mfaRequired, false);
  mockContainer.dataStore.close();

  // 2) Chế độ Supabase: kiểm tra GoTrue MFA endpoints, giữ nguyên aal2 khi đổi MK, dọn unverified factor & refresh về aal1 khi tắt
  const makeJwt = (payload) => {
    const enc = (obj) =>
      Buffer.from(JSON.stringify(obj))
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');
    return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(payload)}.sig`;
  };
  const nowSec = Math.floor(Date.now() / 1000);
  const jwtAal1 = makeJwt({ sub: 'auth-ad-1', aal: 'aal1' });
  const jwtAal2 = makeJwt({ sub: 'auth-ad-1', aal: 'aal2' });
  const calls = [];
  let refreshedTokens = [];
  let currentFactors = [
    { id: 'fac-stale', factor_type: 'totp', status: 'unverified', friendly_name: 'Old' },
    { id: 'fac-verified', factor_type: 'totp', status: 'verified', friendly_name: 'LexisEdu Admin' },
  ];

  const fakeFetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });

    if (url.endsWith('/auth/v1/token?grant_type=password')) {
      return new Response(
        JSON.stringify({
          access_token: jwtAal1,
          refresh_token: 'rt-1',
          expires_at: nowSec + 3600,
          user: { id: 'auth-ad-1' },
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/auth/v1/token?grant_type=refresh_token')) {
      return new Response(
        JSON.stringify({
          access_token: jwtAal1,
          refresh_token: 'rt-2',
          expires_at: nowSec + 3600,
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/auth/v1/user') && method === 'GET') {
      return new Response(JSON.stringify({ id: 'auth-ad-1', factors: currentFactors }), { status: 200 });
    }
    if (url.endsWith('/auth/v1/user') && method === 'PUT') {
      return new Response(JSON.stringify({ id: 'auth-ad-1' }), { status: 200 });
    }
    if (url.includes('/rest/v1/users?')) {
      return new Response(
        JSON.stringify([
          {
            id: '10000000-0000-4000-8000-000000000001',
            auth_uid: 'auth-ad-1',
            phone: '0901234001',
            email: '0901234001@noreply.internal',
            full_name: 'Admin Test',
            role: 'ADMIN',
            status: 'ACTIVE',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ]),
        { status: 200 }
      );
    }
    if (url.endsWith('/auth/v1/factors') && method === 'POST') {
      return new Response(
        JSON.stringify({
          id: 'fac-new',
          friendly_name: body.friendly_name,
          totp: {
            secret: 'JBSWY3DPEHPK3PXP',
            uri: 'otpauth://totp/LexisEdu:Admin?secret=JBSWY3DPEHPK3PXP',
            qr_code: '<?xml version="1.0"?>\n<!-- Generated by SVGo -->\n<svg width="219" height="219"\n     xmlns="http://www.w3.org/2000/svg"></svg>',
          },
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/challenge') && method === 'POST') {
      return new Response(JSON.stringify({ id: 'chg-1' }), { status: 200 });
    }
    if (url.endsWith('/verify') && method === 'POST') {
      if (body.code !== '654321') {
        return new Response(JSON.stringify({ error_code: 'mfa_verification_failed', msg: 'Invalid TOTP code' }), { status: 422 });
      }
      return new Response(
        JSON.stringify({ access_token: jwtAal2, refresh_token: 'rt-aal2', expires_at: nowSec + 3600 }),
        { status: 200 }
      );
    }
    if (url.includes('/auth/v1/factors/') && method === 'DELETE') {
      const id = url.split('/').pop();
      currentFactors = currentFactors.filter((f) => f.id !== id);
      return new Response(JSON.stringify({ id }), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  };

  const sbContainer = createAppContainer({
    dataSourceMode: 'supabase',
    supabaseConfig: { url: 'https://example.supabase.co', anonKey: 'test-anon-key' },
    fetchImpl: fakeFetch,
    onSessionRefreshed: (data) => refreshedTokens.push(data.access_token),
  });
  const sbAuth = sbContainer.services.authService;

  const pendingSb = await sbAuth.login('0901234001', 'Lexis@123456');
  assert.equal(pendingSb.mfaRequired, true);
  assert.equal(pendingSb.factorId, 'fac-verified');
  assert.equal(pendingSb.aal, 'aal1');

  await assert.rejects(
    () => sbAuth.verifyMfaLogin({ factorId: 'fac-verified', code: '000000', pendingSession: pendingSb }),
    ValidationError
  );
  const verifiedSb = await sbAuth.verifyMfaLogin({
    factorId: 'fac-verified',
    code: '654321',
    pendingSession: pendingSb,
  });
  assert.equal(verifiedSb.aal, 'aal2');
  assert.equal(verifiedSb.accessToken, jwtAal2);
  assert.equal(sbContainer.supabaseClient.getCurrentAal(), 'aal2');

  // Đổi mật khẩu KHÔNG được ghi đè JWT aal2 về aal1
  await sbAuth.changePassword(verifiedSb.user.id, 'Lexis@123456', 'LexisNew@123456', 'LexisNew@123456');
  assert.equal(sbContainer.supabaseClient.getCurrentAal(), 'aal2');

  // enrollMfa tự xóa factor unverified cũ trước khi tạo factor mới và mã hóa SVG data URL (kèm viewBox khi GoTrue/SVGo bỏ trống)
  const enrolledSb = await sbAuth.enrollMfa({ friendlyName: 'LexisEdu Admin' });
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/auth/v1/factors/fac-stale')));
  assert.ok(enrolledSb.qrCodeUrl.startsWith('data:image/svg+xml;charset=utf-8,'));
  const decodedSvg = decodeURIComponent(enrolledSb.qrCodeUrl.slice('data:image/svg+xml;charset=utf-8,'.length));
  assert.ok(decodedSvg.startsWith('<svg '));
  assert.ok(decodedSvg.includes('viewBox="0 0 219 219"'));

  // disableMfa xác minh OTP -> DELETE factor -> refresh JWT về lại aal1
  const disabledSb = await sbAuth.disableMfa({ factorId: 'fac-verified', code: '654321' });
  assert.equal(disabledSb.enabled, false);
  assert.equal(disabledSb.aal, 'aal1');
  assert.equal(disabledSb.accessToken, jwtAal1);
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/auth/v1/factors/fac-verified')));
  assert.equal(refreshedTokens.at(-1), jwtAal1);

  // Sau khi tắt, Admin đăng nhập lại không còn yêu cầu OTP
  const afterDisable = await sbAuth.login('0901234001', 'Lexis@123456');
  assert.equal(afterDisable.mfaRequired, false);
});
