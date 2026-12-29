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

/**
 * GoF Adapter — ConcreteAdapter #2:
 * Chuyển đổi nguồn dữ liệu JSON nội bộ dạng camelCase (ví dụ tệp dự phòng offline / test fixtures)
 * sang cùng hệ Domain Entity cho đủ 14 bảng thông qua Target Interface IDataStoreAdapter.
 */
export class CamelCaseDtoAdapter extends IDataStoreAdapter {
  adaptRowToDomain(tableName, raw) {
    if (!raw || typeof raw !== 'object') {
      throw new ValidationError(`Dữ liệu camelCase cho bảng ${tableName} không hợp lệ.`);
    }
    switch (tableName) {
      case 'users':
        return createUserEntity(raw);
      case 'courses':
        return new Course(raw);
      case 'classes':
        return new LmsClass(raw);
      case 'enrollments':
        return new Enrollment(raw);
      case 'lessons':
        return new Lesson(raw);
      case 'materials':
        return new Material(raw);
      case 'lesson_progress':
        return new LessonProgress(raw);
      case 'assessments':
        return new Assessment(raw);
      case 'submissions':
        return new Submission(raw);
      case 'exam_violation_logs':
        return new ExamViolationLog(raw);
      case 'assessment_results':
        return new AssessmentResult(raw);
      case 'result_discussions':
        return ResultDiscussion.fromPersistence(raw);
      case 'certificates':
        return new Certificate(raw);
      case 'notifications':
        return new Notification(raw);
      default:
        throw new ValidationError(`CamelCaseDtoAdapter chưa ánh xạ bảng ${tableName}.`);
    }
  }

  adaptEntityToRaw(tableName, entity) {
    if (tableName === 'users') {
      return {
        id: entity.id,
        email: entity.email,
        fullName: entity.fullName,
        role: entity.role,
        phone: entity.phone,
        avatarUrl: entity.avatarUrl,
        status: entity.status,
        passwordHash: entity.passwordHash ?? null,
        supabaseAuthUid: entity.supabaseAuthUid ?? null,
        createdAt: entity.createdAt,
      };
    }
    return typeof entity.toDTO === 'function' ? entity.toDTO() : entity.toPublicDTO();
  }
}
