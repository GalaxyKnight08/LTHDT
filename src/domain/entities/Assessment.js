import { AssessmentType, SubmissionStatus, ViolationType } from '../enums/LmsEnums.js';
import { BusinessRuleError, ValidationError } from '../errors/DomainErrors.js';

const DEFAULT_RUBRIC = Object.freeze({ listening: 25, speaking: 25, reading: 25, writing: 25 });
const RUBRIC_SKILLS = ['listening', 'speaking', 'reading', 'writing'];

export const ASSESSMENT_SKILL_META = Object.freeze([
  Object.freeze({ key: 'listening', short: 'l', label: 'Listening', marker: 'Listening' }),
  Object.freeze({ key: 'speaking', short: 's', label: 'Speaking', marker: 'Speaking' }),
  Object.freeze({ key: 'reading', short: 'r', label: 'Reading', marker: 'Reading' }),
  Object.freeze({ key: 'writing', short: 'w', label: 'Writing', marker: 'Writing' }),
]);

/**
 * Xác định bài đánh giá có chia phần theo kỹ năng (L/S/R/W) hay không và danh sách kỹ năng được chọn.
 * Tương thích ngược với các bản ghi cũ chưa có cờ `splitBySkills`:
 * - QUIZ_EXAM cũ -> mặc định chia theo các kỹ năng có trọng số > 0.
 * - HOMEWORK cũ -> mặc định gộp 1 ô bài làm chung (false).
 */
export function getAssessmentSkillConfig(assessment) {
  const rubric = assessment?.rubricJson && typeof assessment.rubricJson === 'object' ? assessment.rubricJson : DEFAULT_RUBRIC;
  const splitBySkills =
    typeof rubric.splitBySkills === 'boolean'
      ? rubric.splitBySkills
      : assessment?.type === AssessmentType.QUIZ_EXAM;
  const activeSkills = splitBySkills
    ? ASSESSMENT_SKILL_META.filter((m) => Number(rubric[m.key] ?? 0) > 0).map((m) => ({
        ...m,
        weight: Number(rubric[m.key] ?? 0),
      }))
    : [];
  if (splitBySkills && activeSkills.length === 0) {
    return {
      splitBySkills: true,
      activeSkills: ASSESSMENT_SKILL_META.map((m) => ({ ...m, weight: 25 })),
    };
  }
  return { splitBySkills, activeSkills };
}

export function serializeSkillSections(activeSkills = [], values = {}) {
  return activeSkills
    .map((s) => `[${s.marker}]\n${String(values[s.key] ?? '')}`)
    .join('\n\n');
}

export function parseSkillSections(content, activeSkills = []) {
  const parts = { listening: '', speaking: '', reading: '', writing: '', general: '' };
  if (!content) return parts;
  const raw = String(content);

  // Định dạng [Section]\n...
  const markerRe = /\[(Listening|Speaking|Reading|Writing)\]\r?\n/g;
  const matches = [...raw.matchAll(markerRe)];
  if (matches.length > 0) {
    for (let i = 0; i < matches.length; i += 1) {
      const m = matches[i];
      const key = m[1].toLowerCase();
      const start = m.index + m[0].length;
      const end = i + 1 < matches.length ? matches[i + 1].index : raw.length;
      parts[key] = raw.slice(start, end).replace(/\r?\n\r?\n$/, '');
    }
    return parts;
  }

  // Định dạng cũ 1 dòng của phòng thi F1.4.3
  const rMatch = raw.match(/Reading Q1=([^|]+)/);
  const lMatch = raw.match(/Listening Q2=([^|]+)/);
  const wMatch = raw.match(/Writing:\s*([\s\S]*)$/);
  if (rMatch || lMatch || wMatch) {
    if (rMatch) parts.reading = rMatch[1].trim() === '—' ? '' : rMatch[1].trim();
    if (lMatch) parts.listening = lMatch[1].trim() === '—' ? '' : lMatch[1].trim();
    if (wMatch) parts.writing = wMatch[1].trim();
    return parts;
  }

  // Dữ liệu văn bản thường (bài tập cũ hoặc bài không chia kỹ năng)
  parts.general = raw;
  if (activeSkills.length > 0) {
    parts[activeSkills[0].key] = raw;
  }
  return parts;
}

function assertSafeSubmissionFileUrl(url) {
  if (url === null || url === undefined) return;
  if (typeof url !== 'string') {
    throw new ValidationError('Đường dẫn tệp/bản ghi âm không hợp lệ.', 'fileUrl');
  }
  const trimmed = url.trim();
  if (!trimmed) return;
  const isSafe = /^(https?:\/\/|\/|\.\/|\.\.\/|data:audio\/)/i.test(trimmed);
  if (!isSafe) {
    throw new ValidationError('Đường dẫn tệp/bản ghi âm sử dụng giao thức không an toàn.', 'fileUrl');
  }
}

function assertSafeAttachmentUrl(url) {
  if (url === null || url === undefined) return null;
  if (typeof url !== 'string') {
    throw new ValidationError('Đường dẫn tệp đề bài không hợp lệ.', 'attachmentUrl');
  }
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (!/^(https?:\/\/|\/|\.\/|\.\.\/)/i.test(trimmed)) {
    throw new ValidationError('Đường dẫn tệp đề bài phải bắt đầu bằng https:// hoặc http://.', 'attachmentUrl');
  }
  return trimmed;
}

/** T08: Bài tập / Đề kiểm tra (CRUD — xóa khi chưa có T09) */
export class Assessment {
  #id;
  #classId;
  #createdBy;
  #title;
  #description;
  #attachmentUrl;
  #type;
  #rubricJson;
  #durationMin;
  #dueAt;
  #isProctored;
  #isFinalExam;
  #maxViolations;
  #createdAt;

  constructor({
    id,
    classId,
    createdBy,
    title,
    description = null,
    attachmentUrl = null,
    type = AssessmentType.HOMEWORK,
    rubricJson = DEFAULT_RUBRIC,
    durationMin = null,
    dueAt,
    isProctored = false,
    isFinalExam = false,
    maxViolations = 3,
    createdAt = new Date().toISOString(),
  }) {
    if (!id) throw new ValidationError('Thiếu mã đề/bài tập.', 'id');
    if (!classId) throw new ValidationError('Đề/bài tập phải thuộc về một lớp học.', 'classId');
    if (!createdBy) throw new ValidationError('Thiếu thông tin người tạo bài tập/đề thi.', 'createdBy');
    if (typeof title !== 'string' || title.trim().length < 3) {
      throw new ValidationError('Tiêu đề bài tập/đề thi tối thiểu 3 ký tự.', 'title');
    }
    if (!Object.values(AssessmentType).includes(type)) {
      throw new ValidationError('Loại đánh giá không hợp lệ.', 'type');
    }
    if (isFinalExam && type !== AssessmentType.QUIZ_EXAM) {
      throw new ValidationError('Chỉ đề kiểm tra (QUIZ_EXAM) mới được gắn cờ Kỳ thi cuối kỳ.', 'isFinalExam');
    }
    const normalizedDuration = Assessment.normalizeDurationMin(durationMin);
    if ((isProctored || type === AssessmentType.QUIZ_EXAM) && (normalizedDuration === null || normalizedDuration <= 0)) {
      throw new ValidationError('Đề kiểm tra phải có thời lượng làm bài > 0 phút.', 'durationMin');
    }
    if (normalizedDuration !== null && normalizedDuration <= 0) {
      throw new ValidationError('Thời lượng làm bài phải lớn hơn 0 phút.', 'durationMin');
    }
    Assessment.validateDueAt(dueAt);
    const effectiveRubric = rubricJson === null || rubricJson === undefined ? { ...DEFAULT_RUBRIC } : rubricJson;
    Assessment.validateRubric(effectiveRubric);
    const violNum = Number(maxViolations);
    if (!Number.isInteger(violNum) || violNum < 1 || violNum > 10) {
      throw new ValidationError('Ngưỡng vi phạm tối đa phải là số nguyên từ 1 đến 10 lần.', 'maxViolations');
    }

    this.#id = id;
    this.#classId = classId;
    this.#createdBy = createdBy;
    this.#title = title.trim();
    this.#description = typeof description === 'string' && description.trim() ? description.trim() : null;
    this.#attachmentUrl = assertSafeAttachmentUrl(attachmentUrl);
    this.#type = type;
    this.#rubricJson = structuredClone(effectiveRubric);
    this.#durationMin = normalizedDuration;
    this.#dueAt = dueAt;
    this.#isProctored = Boolean(isProctored);
    this.#isFinalExam = Boolean(isFinalExam);
    this.#maxViolations = violNum;
    this.#createdAt = createdAt;
  }

  static normalizeDurationMin(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string' && value.trim() === '') return null;
    if (typeof value === 'boolean') {
      throw new ValidationError('Thời lượng làm bài phải là số phút hợp lệ.', 'durationMin');
    }
    const n = Number(value);
    if (!Number.isFinite(n)) {
      throw new ValidationError('Thời lượng làm bài phải là số phút hợp lệ.', 'durationMin');
    }
    return n;
  }

  static validateDueAt(dueAt) {
    if (!dueAt || typeof dueAt !== 'string' || Number.isNaN(Date.parse(dueAt))) {
      throw new ValidationError('Hạn nộp không hợp lệ.', 'dueAt');
    }
  }

  static validateRubric(rubricJson) {
    if (!rubricJson || typeof rubricJson !== 'object' || Array.isArray(rubricJson)) {
      throw new ValidationError('Cấu trúc trọng số Rubric không hợp lệ.', 'rubricJson');
    }
    if (rubricJson.splitBySkills !== undefined && typeof rubricJson.splitBySkills !== 'boolean') {
      throw new ValidationError('Cờ chia theo kỹ năng không hợp lệ.', 'rubricJson');
    }
    let total = 0;
    for (const skill of RUBRIC_SKILLS) {
      const val = rubricJson[skill] ?? 0;
      const n = Number(val);
      if (typeof val === 'boolean' || !Number.isFinite(n) || n < 0 || n > 100) {
        throw new ValidationError(`Trọng số Rubric kỹ năng "${skill}" phải từ 0 đến 100.`, 'rubricJson');
      }
      total += n;
    }
    if (Math.abs(total - 100) > 0.01) {
      throw new ValidationError('Tổng trọng số 4 kỹ năng Rubric phải bằng 100%.', 'rubricJson');
    }
  }

  get id() { return this.#id; }
  get classId() { return this.#classId; }
  get createdBy() { return this.#createdBy; }
  get title() { return this.#title; }
  get description() { return this.#description; }
  get attachmentUrl() { return this.#attachmentUrl; }
  get type() { return this.#type; }
  get rubricJson() { return structuredClone(this.#rubricJson); }
  get durationMin() { return this.#durationMin; }
  get dueAt() { return this.#dueAt; }
  get isProctored() { return this.#isProctored; }
  get isFinalExam() { return this.#isFinalExam; }
  get maxViolations() { return this.#maxViolations; }
  get createdAt() { return this.#createdAt; }

  update({ title, description, attachmentUrl, rubricJson, durationMin, dueAt, isProctored, isFinalExam, maxViolations }) {
    if (title !== undefined) {
      if (typeof title !== 'string' || title.trim().length < 3) {
        throw new ValidationError('Tiêu đề bài tập/đề thi tối thiểu 3 ký tự.', 'title');
      }
      this.#title = title.trim();
    }
    if (description !== undefined) {
      this.#description = typeof description === 'string' && description.trim() ? description.trim() : null;
    }
    if (attachmentUrl !== undefined) {
      this.#attachmentUrl = assertSafeAttachmentUrl(attachmentUrl);
    }
    if (rubricJson !== undefined) {
      const nextRubric = rubricJson === null ? { ...DEFAULT_RUBRIC } : rubricJson;
      Assessment.validateRubric(nextRubric);
      this.#rubricJson = structuredClone(nextRubric);
    }
    const nextProctored = isProctored !== undefined ? Boolean(isProctored) : this.#isProctored;
    const nextFinal = isFinalExam !== undefined ? Boolean(isFinalExam) : this.#isFinalExam;
    if (nextFinal && this.#type !== AssessmentType.QUIZ_EXAM) {
      throw new ValidationError('Chỉ đề kiểm tra (QUIZ_EXAM) mới được gắn cờ Kỳ thi cuối kỳ.', 'isFinalExam');
    }
    const nextDuration = durationMin !== undefined ? Assessment.normalizeDurationMin(durationMin) : this.#durationMin;
    if ((nextProctored || this.#type === AssessmentType.QUIZ_EXAM) && (nextDuration === null || nextDuration <= 0)) {
      throw new ValidationError('Đề kiểm tra phải có thời lượng làm bài > 0 phút.', 'durationMin');
    }
    if (nextDuration !== null && nextDuration <= 0) {
      throw new ValidationError('Thời lượng làm bài phải lớn hơn 0 phút.', 'durationMin');
    }
    if (dueAt !== undefined) {
      Assessment.validateDueAt(dueAt);
      this.#dueAt = dueAt;
    }
    if (maxViolations !== undefined) {
      const violNum = Number(maxViolations);
      if (!Number.isInteger(violNum) || violNum < 1 || violNum > 10) {
        throw new ValidationError('Ngưỡng vi phạm tối đa phải là số nguyên từ 1 đến 10 lần.', 'maxViolations');
      }
      this.#maxViolations = violNum;
    }
    this.#durationMin = nextDuration;
    this.#isProctored = nextProctored;
    this.#isFinalExam = nextFinal;
  }

  toDTO() {
    return {
      id: this.#id,
      classId: this.#classId,
      createdBy: this.#createdBy,
      title: this.#title,
      description: this.#description,
      attachmentUrl: this.#attachmentUrl,
      type: this.#type,
      rubricJson: structuredClone(this.#rubricJson),
      durationMin: this.#durationMin,
      dueAt: this.#dueAt,
      isProctored: this.#isProctored,
      isFinalExam: this.#isFinalExam,
      maxViolations: this.#maxViolations,
      createdAt: this.#createdAt,
    };
  }
}

/** T09: Bài nộp (CRU — Không xóa, áp dụng State Machine Guard) */
export class Submission {
  #id;
  #assessmentId;
  #enrollmentId;
  #content;
  #fileUrl;
  #startedAt;
  #submittedAt;
  #status;

  constructor({
    id,
    assessmentId,
    enrollmentId,
    content = null,
    fileUrl = null,
    startedAt = new Date().toISOString(),
    submittedAt = null,
    status = SubmissionStatus.IN_PROGRESS,
  }) {
    if (!id) throw new ValidationError('Thiếu mã bài nộp.', 'id');
    if (!assessmentId || !enrollmentId) {
      throw new ValidationError('Bài nộp phải gắn với đề kiểm tra và lượt ghi danh.');
    }
    if (!Object.values(SubmissionStatus).includes(status)) {
      throw new ValidationError('Trạng thái bài nộp không hợp lệ.', 'status');
    }

    assertSafeSubmissionFileUrl(fileUrl);
    this.#id = id;
    this.#assessmentId = assessmentId;
    this.#enrollmentId = enrollmentId;
    this.#content = content;
    this.#fileUrl = fileUrl;
    this.#startedAt = startedAt;
    this.#submittedAt = submittedAt;
    this.#status = status;
  }

  get id() { return this.#id; }
  get assessmentId() { return this.#assessmentId; }
  get enrollmentId() { return this.#enrollmentId; }
  get content() { return this.#content; }
  get fileUrl() { return this.#fileUrl; }
  get startedAt() { return this.#startedAt; }
  get submittedAt() { return this.#submittedAt; }
  get status() { return this.#status; }

  saveDraft({ content, fileUrl }) {
    if (this.#status !== SubmissionStatus.IN_PROGRESS) {
      throw new BusinessRuleError('Chỉ bài làm đang ở trạng thái Bản nháp (IN_PROGRESS) mới lưu nháp được.');
    }
    if (fileUrl !== undefined) assertSafeSubmissionFileUrl(fileUrl);
    if (content !== undefined) this.#content = content;
    if (fileUrl !== undefined) this.#fileUrl = fileUrl;
  }

  submit({ content, fileUrl, autoSubmit = false } = {}, now = new Date().toISOString()) {
    if (this.#status !== SubmissionStatus.IN_PROGRESS) {
      throw new BusinessRuleError('Bài làm đã nộp hoặc đã khóa, không thể nộp đè.');
    }
    const nextContent = content !== undefined ? content : this.#content;
    const nextFileUrl = fileUrl !== undefined ? fileUrl : this.#fileUrl;
    if (fileUrl !== undefined) assertSafeSubmissionFileUrl(fileUrl);
    if (!autoSubmit) {
      const hasContent = typeof nextContent === 'string' && nextContent.trim().length > 0;
      const hasFile = typeof nextFileUrl === 'string' && nextFileUrl.trim().length > 0;
      if (!hasContent && !hasFile) {
        throw new ValidationError('Vui lòng nhập nội dung bài làm hoặc đính kèm tệp/bản ghi âm trước khi nộp.');
      }
    }
    this.#content = nextContent;
    this.#fileUrl = nextFileUrl;
    this.#submittedAt = now;
    this.#status = autoSubmit ? SubmissionStatus.AUTO_SUBMITTED : SubmissionStatus.SUBMITTED;
  }

  markGraded() {
    if (this.#status === SubmissionStatus.IN_PROGRESS) {
      throw new BusinessRuleError('Không thể chuyển sang Đã chấm khi thí sinh chưa nộp bài.');
    }
    this.#status = SubmissionStatus.GRADED;
  }

  toDTO() {
    return {
      id: this.#id,
      assessmentId: this.#assessmentId,
      enrollmentId: this.#enrollmentId,
      content: this.#content,
      fileUrl: this.#fileUrl,
      startedAt: this.#startedAt,
      submittedAt: this.#submittedAt,
      status: this.#status,
    };
  }
}

/** T10: Nhật ký vi phạm phòng thi (CR — Chỉ ghi thêm, cấm sửa/xóa) */
export class ExamViolationLog {
  #id;
  #submissionId;
  #violationType;
  #detail;
  #occurredAt;

  constructor({
    id,
    submissionId,
    violationType = ViolationType.TAB_SWITCH,
    detail = null,
    occurredAt = new Date().toISOString(),
  }) {
    if (!id) throw new ValidationError('Thiếu mã nhật ký vi phạm.', 'id');
    if (!submissionId) throw new ValidationError('Thiếu mã phiên làm bài.', 'submissionId');
    if (!Object.values(ViolationType).includes(violationType)) {
      throw new ValidationError('Loại vi phạm không hợp lệ.', 'violationType');
    }

    this.#id = id;
    this.#submissionId = submissionId;
    this.#violationType = violationType;
    this.#detail = detail;
    this.#occurredAt = occurredAt;
  }

  get id() { return this.#id; }
  get submissionId() { return this.#submissionId; }
  get violationType() { return this.#violationType; }
  get detail() { return this.#detail; }
  get occurredAt() { return this.#occurredAt; }

  toDTO() {
    return {
      id: this.#id,
      submissionId: this.#submissionId,
      violationType: this.#violationType,
      detail: this.#detail,
      occurredAt: this.#occurredAt,
    };
  }
}
