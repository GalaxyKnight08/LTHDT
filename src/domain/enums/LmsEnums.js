/**
 * Các Enum trạng thái và vai trò chuẩn theo Đặc tả T01–T14 (TT 09/2021).
 */
export const UserRole = Object.freeze({
  ADMIN: 'ADMIN',
  TEACHER: 'TEACHER',
  STUDENT: 'STUDENT',
});

export const UserStatus = Object.freeze({
  ACTIVE: 'ACTIVE',
  LOCKED: 'LOCKED',
});

export const CourseStatus = Object.freeze({
  OPEN: 'OPEN',
  ARCHIVED: 'ARCHIVED',
});

export const ClassStatus = Object.freeze({
  UPCOMING: 'UPCOMING',
  ACTIVE: 'ACTIVE',
  CLOSED: 'CLOSED',
});

export const EnrollmentStatus = Object.freeze({
  STUDYING: 'STUDYING',
  COMPLETED: 'COMPLETED',
  DROPPED: 'DROPPED',
});

export const AssessmentType = Object.freeze({
  HOMEWORK: 'HOMEWORK',
  QUIZ_EXAM: 'QUIZ_EXAM',
});

export const SubmissionStatus = Object.freeze({
  IN_PROGRESS: 'IN_PROGRESS',
  SUBMITTED: 'SUBMITTED',
  AUTO_SUBMITTED: 'AUTO_SUBMITTED',
  GRADED: 'GRADED',
});

export const ViolationType = Object.freeze({
  TAB_SWITCH: 'TAB_SWITCH',
  WINDOW_BLUR: 'WINDOW_BLUR',
  EXIT_FULLSCREEN: 'EXIT_FULLSCREEN',
});

export const CertificateStatus = Object.freeze({
  ISSUED: 'ISSUED',
  REVOKED: 'REVOKED',
});

export const NotificationType = Object.freeze({
  ENROLLMENT: 'ENROLLMENT',
  ASSESSMENT: 'ASSESSMENT',
  GRADED: 'GRADED',
  DISCUSSION: 'DISCUSSION',
  CERTIFICATE: 'CERTIFICATE',
  GENERAL: 'GENERAL',
});
