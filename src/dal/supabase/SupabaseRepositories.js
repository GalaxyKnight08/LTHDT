import { DataModeViolationError, NotFoundError } from '../../domain/errors/DomainErrors.js';
import {
  IAppendOnlyRepository,
  ICruRepository,
  ICrudRepository,
  IUnitOfWork,
} from '../interfaces/IRepositories.js';

function rawOptions(tableName, { isInsert = false } = {}) {
  return {
    omitPasswordHash: tableName === 'users',
    omitNonUuidId: isInsert,
  };
}

class SupabaseCruRepository extends ICruRepository {
  #tableName;
  #tableCode;
  #client;
  #adapter;

  constructor(tableName, tableCode, client, adapter) {
    super();
    this.#tableName = tableName;
    this.#tableCode = tableCode;
    this.#client = client;
    this.#adapter = adapter;
  }

  async findAll() {
    const rows = await this.#client.select(this.#tableName, 'select=*');
    return this.#adapter.adaptManyToDomain(this.#tableName, rows);
  }

  async findById(id) {
    const rows = await this.#client.select(
      this.#tableName,
      `select=*&id=eq.${encodeURIComponent(String(id))}&limit=1`
    );
    return rows[0] ? this.#adapter.adaptRowToDomain(this.#tableName, rows[0]) : null;
  }

  async insert(entity) {
    const raw = this.#adapter.adaptEntityToRaw(this.#tableName, entity, rawOptions(this.#tableName, { isInsert: true }));
    const saved = await this.#client.insert(this.#tableName, raw);
    return saved ? this.#adapter.adaptRowToDomain(this.#tableName, saved) : entity;
  }

  async update(entity) {
    const raw = this.#adapter.adaptEntityToRaw(this.#tableName, entity, rawOptions(this.#tableName));
    const saved = await this.#client.updateById(this.#tableName, entity.id, raw);
    if (!saved) throw new NotFoundError(this.#tableName, entity.id);
    return this.#adapter.adaptRowToDomain(this.#tableName, saved);
  }

  async deleteById(_id) {
    throw new DataModeViolationError(this.#tableCode, 'DELETE');
  }
}

class SupabaseAppendOnlyRepository extends IAppendOnlyRepository {
  #tableName;
  #tableCode;
  #client;
  #adapter;

  constructor(tableName, tableCode, client, adapter) {
    super();
    this.#tableName = tableName;
    this.#tableCode = tableCode;
    this.#client = client;
    this.#adapter = adapter;
  }

  async findAll() {
    const rows = await this.#client.select(this.#tableName, 'select=*');
    return this.#adapter.adaptManyToDomain(this.#tableName, rows);
  }

  async findById(id) {
    const rows = await this.#client.select(
      this.#tableName,
      `select=*&id=eq.${encodeURIComponent(String(id))}&limit=1`
    );
    return rows[0] ? this.#adapter.adaptRowToDomain(this.#tableName, rows[0]) : null;
  }

  async append(entity) {
    const raw = this.#adapter.adaptEntityToRaw(this.#tableName, entity, rawOptions(this.#tableName, { isInsert: true }));
    const saved = await this.#client.insert(this.#tableName, raw);
    return saved ? this.#adapter.adaptRowToDomain(this.#tableName, saved) : entity;
  }

  async update(_entity) {
    throw new DataModeViolationError(this.#tableCode, 'UPDATE');
  }

  async deleteById(_id) {
    throw new DataModeViolationError(this.#tableCode, 'DELETE');
  }
}

class SupabaseCrudRepository extends ICrudRepository {
  #tableName;
  #client;
  #adapter;

  constructor(tableName, client, adapter) {
    super();
    this.#tableName = tableName;
    this.#client = client;
    this.#adapter = adapter;
  }

  async findAll() {
    const rows = await this.#client.select(this.#tableName, 'select=*');
    return this.#adapter.adaptManyToDomain(this.#tableName, rows);
  }

  async findById(id) {
    const rows = await this.#client.select(
      this.#tableName,
      `select=*&id=eq.${encodeURIComponent(String(id))}&limit=1`
    );
    return rows[0] ? this.#adapter.adaptRowToDomain(this.#tableName, rows[0]) : null;
  }

  async insert(entity) {
    const raw = this.#adapter.adaptEntityToRaw(this.#tableName, entity, rawOptions(this.#tableName, { isInsert: true }));
    const saved = await this.#client.insert(this.#tableName, raw);
    return saved ? this.#adapter.adaptRowToDomain(this.#tableName, saved) : entity;
  }

  async update(entity) {
    const raw = this.#adapter.adaptEntityToRaw(this.#tableName, entity, rawOptions(this.#tableName));
    const saved = await this.#client.updateById(this.#tableName, entity.id, raw);
    if (!saved) throw new NotFoundError(this.#tableName, entity.id);
    return this.#adapter.adaptRowToDomain(this.#tableName, saved);
  }

  async deleteById(id) {
    const deleted = await this.#client.deleteById(this.#tableName, id);
    if (!deleted) throw new NotFoundError(this.#tableName, id);
    return true;
  }
}

/**
 * UnitOfWork cho chế độ Supabase:
 * Các giao dịch ACID đa bảng được thực thi trực tiếp phía PostgreSQL RPC (không giả lập rollback ở trình duyệt).
 */
export class SupabaseUnitOfWork extends IUnitOfWork {
  async runInTransaction(workFn) {
    return workFn();
  }
}

/**
 * Bộ ánh xạ chuẩn giữa 5 hàm RPC PostgreSQL của lexisLMS và tham số/DTO camelCase của tầng BLL.
 */
export class SupabaseRpcMapper {
  #client;
  #adapter;

  constructor(client, adapter) {
    this.#client = client;
    this.#adapter = adapter;
  }

  async enrollStudent({ classId, studentId }) {
    const raw = await this.#client.rpc('rpc_enroll_student', {
      p_class_id: classId,
      p_student_id: studentId,
    });
    return this.#adapter.adaptRowToDomain('enrollments', raw).toDTO();
  }

  async gradeSubmission({ submissionId, listeningScore = null, speakingScore = null, readingScore = null, writingScore = null, feedback = null }) {
    const raw = await this.#client.rpc('rpc_grade_submission', {
      p_submission_id: submissionId,
      p_listening: listeningScore,
      p_speaking: speakingScore,
      p_reading: readingScore,
      p_writing: writingScore,
      p_feedback: feedback,
    });
    return this.#adapter.adaptRowToDomain('assessment_results', raw).toDTO();
  }

  async recordExamViolation({ submissionId, violationType, detail = null }) {
    const raw = await this.#client.rpc('rpc_record_exam_violation', {
      p_submission_id: submissionId,
      p_violation_type: violationType,
      p_detail: detail,
    });
    return {
      log: raw?.violation ? this.#adapter.adaptRowToDomain('exam_violation_logs', raw.violation).toDTO() : null,
      violationCount: Number(raw?.total_count ?? 0),
      maxViolations: Number(raw?.max_violations ?? 0),
      autoSubmitted: Boolean(raw?.auto_submitted),
      submission: raw?.submission ? this.#adapter.adaptRowToDomain('submissions', raw.submission).toDTO() : null,
    };
  }

  async issueCertificate({ enrollmentId, certCode }) {
    const raw = await this.#client.rpc('rpc_issue_certificate', {
      p_enrollment_id: enrollmentId,
      p_cert_code: certCode,
    });
    return this.#adapter.adaptRowToDomain('certificates', raw).toDTO();
  }

  async revokeCertificate({ certificateId, reason }) {
    const raw = await this.#client.rpc('rpc_revoke_certificate', {
      p_certificate_id: certificateId,
      p_reason: reason,
    });
    return this.#adapter.adaptRowToDomain('certificates', raw).toDTO();
  }

  async autoSubmitExam({ submissionId, content = null, fileUrl = null }) {
    const raw = await this.#client.rpc('rpc_auto_submit_exam', {
      p_submission_id: submissionId,
      p_content: content,
      p_file_url: fileUrl,
    });
    return this.#adapter.adaptRowToDomain('submissions', raw).toDTO();
  }

  async reorderLessons({ classId, lessonIds }) {
    const rows = await this.#client.rpc('rpc_reorder_lessons', {
      p_class_id: classId,
      p_lesson_ids: lessonIds,
    });
    const list = Array.isArray(rows) ? rows : [];
    return this.#adapter.adaptManyToDomain('lessons', list).map((l) => l.toDTO());
  }
}

export function createSupabaseRepositoryRegistry(client, adapter) {
  return {
    users: new SupabaseCruRepository('users', 'T01', client, adapter),
    courses: new SupabaseCruRepository('courses', 'T02', client, adapter),
    classes: new SupabaseCruRepository('classes', 'T03', client, adapter),
    enrollments: new SupabaseCruRepository('enrollments', 'T04', client, adapter),
    lessons: new SupabaseCrudRepository('lessons', client, adapter),
    materials: new SupabaseCrudRepository('materials', client, adapter),
    lessonProgress: new SupabaseCruRepository('lesson_progress', 'T07', client, adapter),
    assessments: new SupabaseCrudRepository('assessments', client, adapter),
    submissions: new SupabaseCruRepository('submissions', 'T09', client, adapter),
    examViolationLogs: new SupabaseAppendOnlyRepository('exam_violation_logs', 'T10', client, adapter),
    assessmentResults: new SupabaseCruRepository('assessment_results', 'T11', client, adapter),
    resultDiscussions: new SupabaseAppendOnlyRepository('result_discussions', 'T12', client, adapter),
    certificates: new SupabaseCruRepository('certificates', 'T13', client, adapter),
    notifications: new SupabaseCrudRepository('notifications', client, adapter),
  };
}
