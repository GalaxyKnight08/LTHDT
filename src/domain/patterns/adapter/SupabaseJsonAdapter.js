import { createUserEntity } from '../../entities/BaseUser.js';
import { Course } from '../../entities/Course.js';
import { LmsClass } from '../../entities/LmsClass.js';
import { Enrollment } from '../../entities/Enrollment.js';
import { Lesson, Material, LessonProgress } from '../../entities/Lesson.js';
import { Assessment, Submission, ExamViolationLog } from '../../entities/Assessment.js';
import { AssessmentResult, ResultDiscussion } from '../../entities/AssessmentResult.js';
import { Certificate } from '../../entities/Certificate.js';
import { Notification } from '../../entities/Notification.js';
import { ValidationError } from '../../errors/DomainErrors.js';
import { IDataStoreAdapter } from './IDataStoreAdapter.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

/**
 * GoF Adapter — ConcreteAdapter #1:
 * Dịch dữ liệu JSON snake_case chuẩn Supabase (PostgREST / PostgreSQL) sang Domain Entity và ngược lại.
 * Nhờ Adapter này, tầng BLL & Domain hoàn toàn không bị phụ thuộc cấu trúc cột của Supabase.
 */
export class SupabaseJsonAdapter extends IDataStoreAdapter {
  #parseJsonField(value, fieldName, fallback) {
    if (value === undefined || value === null) return fallback;
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        throw new ValidationError(`Dữ liệu JSON ở trường "${fieldName}" không hợp lệ.`, fieldName);
      }
    }
    return value;
  }

  adaptRowToDomain(tableName, raw) {
    if (!raw || typeof raw !== 'object') {
      throw new ValidationError(`Dữ liệu JSON Supabase cho bảng ${tableName} không hợp lệ.`);
    }

    switch (tableName) {
      case 'users':
        return createUserEntity({
          id: raw.id,
          email: raw.email,
          fullName: raw.full_name,
          role: raw.role,
          phone: raw.phone ?? null,
          avatarUrl: raw.avatar_url ?? null,
          status: raw.status,
          passwordHash: raw.password_hash ?? null,
          supabaseAuthUid: raw.auth_uid ?? null,
          createdAt: raw.created_at,
        });

      case 'courses':
        return new Course({
          id: raw.id,
          code: raw.code,
          name: raw.name,
          outputStandard: raw.output_standard,
          minScore: raw.min_score,
          description: raw.description ?? null,
          status: raw.status,
          createdAt: raw.created_at,
        });

      case 'classes':
        return new LmsClass({
          id: raw.id,
          courseId: raw.course_id,
          teacherId: raw.teacher_id,
          classCode: raw.class_code,
          className: raw.class_name,
          startDate: raw.start_date,
          endDate: raw.end_date,
          schedule: raw.schedule ?? null,
          status: raw.status,
          createdAt: raw.created_at,
        });

      case 'enrollments':
        return new Enrollment({
          id: raw.id,
          classId: raw.class_id,
          studentId: raw.student_id,
          enrolledAt: raw.enrolled_at,
          status: raw.status,
          completedAt: raw.completed_at ?? null,
          updatedAt: raw.updated_at,
        });

      case 'lessons':
        return new Lesson({
          id: raw.id,
          classId: raw.class_id,
          createdBy: raw.created_by,
          title: raw.title,
          description: raw.description ?? null,
          orderIndex: raw.order_index,
          isPublished: raw.is_published,
          createdAt: raw.created_at,
          updatedAt: raw.updated_at,
        });

      case 'materials':
        return new Material({
          id: raw.id,
          lessonId: raw.lesson_id,
          createdBy: raw.created_by,
          title: raw.title,
          fileType: raw.file_type,
          fileUrl: raw.file_url,
          fileSize: raw.file_size,
          createdAt: raw.created_at,
          updatedAt: raw.updated_at,
        });

      case 'lesson_progress':
        return new LessonProgress({
          id: raw.id,
          enrollmentId: raw.enrollment_id,
          lessonId: raw.lesson_id,
          isCompleted: raw.is_completed,
          completedAt: raw.completed_at ?? null,
          lastAccessedAt: raw.last_accessed_at,
          updatedAt: raw.updated_at,
        });

      case 'assessments':
        return new Assessment({
          id: raw.id,
          classId: raw.class_id,
          createdBy: raw.created_by,
          title: raw.title,
          description: raw.description ?? null,
          attachmentUrl: raw.attachment_url ?? null,
          type: raw.type,
          rubricJson: this.#parseJsonField(raw.rubric_json, 'rubric_json', undefined),
          durationMin: raw.duration_min ?? null,
          dueAt: raw.due_at,
          isProctored: raw.is_proctored,
          isFinalExam: Boolean(raw.is_final_exam),
          maxViolations: raw.max_violations ?? 3,
          createdAt: raw.created_at,
        });

      case 'submissions':
        return new Submission({
          id: raw.id,
          assessmentId: raw.assessment_id,
          enrollmentId: raw.enrollment_id,
          content: raw.content ?? null,
          fileUrl: raw.file_url ?? null,
          startedAt: raw.started_at,
          submittedAt: raw.submitted_at ?? null,
          status: raw.status,
        });

      case 'exam_violation_logs':
        return new ExamViolationLog({
          id: raw.id,
          submissionId: raw.submission_id,
          violationType: raw.violation_type,
          detail: raw.detail ?? null,
          occurredAt: raw.occurred_at,
        });

      case 'assessment_results':
        return new AssessmentResult({
          id: raw.id,
          submissionId: raw.submission_id,
          gradedBy: raw.graded_by,
          listeningScore: raw.listening_score ?? null,
          speakingScore: raw.speaking_score ?? null,
          readingScore: raw.reading_score ?? null,
          writingScore: raw.writing_score ?? null,
          feedback: raw.feedback ?? null,
          revisionCount: raw.revision_count ?? 0,
          gradedAt: raw.graded_at,
          updatedAt: raw.updated_at,
        });

      case 'result_discussions':
        return ResultDiscussion.fromPersistence({
          id: raw.id,
          resultId: raw.result_id,
          senderId: raw.sender_id,
          content: raw.content,
          createdAt: raw.created_at,
        });

      case 'certificates':
        return new Certificate({
          id: raw.id,
          enrollmentId: raw.enrollment_id,
          certCode: raw.cert_code,
          studentNameSnap: raw.student_name_snap,
          courseNameSnap: raw.course_name_snap,
          scoresSnap: this.#parseJsonField(raw.scores_snap, 'scores_snap', null),
          issuedAt: raw.issued_at,
          status: raw.status,
          revokeReason: raw.revoke_reason ?? null,
          revokedAt: raw.revoked_at ?? null,
        });

      case 'notifications':
        return new Notification({
          id: raw.id,
          senderId: raw.sender_id ?? null,
          recipientId: raw.recipient_id,
          classId: raw.class_id ?? null,
          title: raw.title,
          content: raw.content,
          type: raw.type,
          isRead: raw.is_read,
          readAt: raw.read_at ?? null,
          createdAt: raw.created_at,
        });

      default:
        throw new ValidationError(`Không hỗ trợ bảng ${tableName} trong SupabaseJsonAdapter.`);
    }
  }

  adaptEntityToRaw(tableName, entity, options = {}) {
    const { omitPasswordHash = false, omitNonUuidId = false } = options ?? {};
    const finalizeRow = (row) => {
      if (omitNonUuidId && !isUuid(row.id)) {
        const next = { ...row };
        delete next.id;
        return next;
      }
      return row;
    };

    switch (tableName) {
      case 'users': {
        const row = {
          id: entity.id,
          email: entity.email,
          full_name: entity.fullName,
          role: entity.role,
          phone: entity.phone,
          avatar_url: entity.avatarUrl,
          status: entity.status,
          auth_uid: entity.supabaseAuthUid,
          created_at: entity.createdAt,
        };
        if (!omitPasswordHash) {
          row.password_hash = entity.passwordHash ?? null;
        }
        return finalizeRow(row);
      }

      case 'courses':
        return finalizeRow({
          id: entity.id,
          code: entity.code,
          name: entity.name,
          output_standard: entity.outputStandard,
          min_score: entity.minScore,
          description: entity.description,
          status: entity.status,
          created_at: entity.createdAt,
        });

      case 'classes':
        return finalizeRow({
          id: entity.id,
          course_id: entity.courseId,
          teacher_id: entity.teacherId,
          class_code: entity.classCode,
          class_name: entity.className,
          start_date: entity.startDate,
          end_date: entity.endDate,
          schedule: entity.schedule,
          status: entity.status,
          created_at: entity.createdAt,
        });

      case 'enrollments':
        return finalizeRow({
          id: entity.id,
          class_id: entity.classId,
          student_id: entity.studentId,
          enrolled_at: entity.enrolledAt,
          status: entity.status,
          completed_at: entity.completedAt,
          updated_at: entity.updatedAt,
        });

      case 'lessons':
        return finalizeRow({
          id: entity.id,
          class_id: entity.classId,
          created_by: entity.createdBy,
          title: entity.title,
          description: entity.description,
          order_index: entity.orderIndex,
          is_published: entity.isPublished,
          created_at: entity.createdAt,
          updated_at: entity.updatedAt,
        });

      case 'materials':
        return finalizeRow({
          id: entity.id,
          lesson_id: entity.lessonId,
          created_by: entity.createdBy,
          title: entity.title,
          file_type: entity.fileType,
          file_url: entity.fileUrl,
          file_size: entity.fileSize,
          created_at: entity.createdAt,
          updated_at: entity.updatedAt,
        });

      case 'lesson_progress':
        return finalizeRow({
          id: entity.id,
          enrollment_id: entity.enrollmentId,
          lesson_id: entity.lessonId,
          is_completed: entity.isCompleted,
          completed_at: entity.completedAt,
          last_accessed_at: entity.lastAccessedAt,
          updated_at: entity.updatedAt,
        });

      case 'assessments':
        return finalizeRow({
          id: entity.id,
          class_id: entity.classId,
          created_by: entity.createdBy,
          title: entity.title,
          description: entity.description,
          attachment_url: entity.attachmentUrl,
          type: entity.type,
          rubric_json: entity.rubricJson,
          duration_min: entity.durationMin,
          due_at: entity.dueAt,
          is_proctored: entity.isProctored,
          is_final_exam: entity.isFinalExam,
          max_violations: entity.maxViolations,
          created_at: entity.createdAt,
        });

      case 'submissions':
        return finalizeRow({
          id: entity.id,
          assessment_id: entity.assessmentId,
          enrollment_id: entity.enrollmentId,
          content: entity.content,
          file_url: entity.fileUrl,
          started_at: entity.startedAt,
          submitted_at: entity.submittedAt,
          status: entity.status,
        });

      case 'exam_violation_logs':
        return finalizeRow({
          id: entity.id,
          submission_id: entity.submissionId,
          violation_type: entity.violationType,
          detail: entity.detail,
          occurred_at: entity.occurredAt,
        });

      case 'assessment_results':
        return finalizeRow({
          id: entity.id,
          submission_id: entity.submissionId,
          graded_by: entity.gradedBy,
          listening_score: entity.listeningScore,
          speaking_score: entity.speakingScore,
          reading_score: entity.readingScore,
          writing_score: entity.writingScore,
          feedback: entity.feedback,
          revision_count: entity.revisionCount,
          graded_at: entity.gradedAt,
          updated_at: entity.updatedAt,
        });

      case 'result_discussions':
        return finalizeRow({
          id: entity.id,
          result_id: entity.resultId,
          sender_id: entity.senderId,
          content: entity.content,
          created_at: entity.createdAt,
        });

      case 'certificates':
        return finalizeRow({
          id: entity.id,
          enrollment_id: entity.enrollmentId,
          cert_code: entity.certCode,
          student_name_snap: entity.studentNameSnap,
          course_name_snap: entity.courseNameSnap,
          scores_snap: entity.scoresSnap,
          issued_at: entity.issuedAt,
          status: entity.status,
          revoke_reason: entity.revokeReason,
          revoked_at: entity.revokedAt,
        });

      case 'notifications':
        return finalizeRow({
          id: entity.id,
          sender_id: entity.senderId,
          recipient_id: entity.recipientId,
          class_id: entity.classId,
          title: entity.title,
          content: entity.content,
          type: entity.type,
          is_read: entity.isRead,
          read_at: entity.readAt,
          created_at: entity.createdAt,
        });

      default:
        throw new ValidationError(`Không hỗ trợ chuyển đổi thực thể sang bảng ${tableName}.`);
    }
  }
}
