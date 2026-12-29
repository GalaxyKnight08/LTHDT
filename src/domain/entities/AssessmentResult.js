import { SubmissionStatus } from '../enums/LmsEnums.js';
import { BusinessRuleError, ValidationError } from '../errors/DomainErrors.js';

/** T11: Kết quả chấm 4 kỹ năng theo Rubric (CRU — Không xóa, sửa điểm tăng revision_count) */
export class AssessmentResult {
  #id;
  #submissionId;
  #gradedBy;
  #listeningScore;
  #speakingScore;
  #readingScore;
  #writingScore;
  #feedback;
  #revisionCount;
  #gradedAt;
  #updatedAt;

  constructor({
    id,
    submissionId,
    gradedBy,
    listeningScore = null,
    speakingScore = null,
    readingScore = null,
    writingScore = null,
    feedback = null,
    revisionCount = 0,
    gradedAt = new Date().toISOString(),
    updatedAt = new Date().toISOString(),
  }) {
    if (!id) throw new ValidationError('Thiếu mã kết quả.', 'id');
    if (!submissionId || !gradedBy) {
      throw new ValidationError('Kết quả phải gắn với bài nộp và giảng viên chấm.');
    }
    const normalizedListening = AssessmentResult.normalizeSkillScore(listeningScore);
    const normalizedSpeaking = AssessmentResult.normalizeSkillScore(speakingScore);
    const normalizedReading = AssessmentResult.normalizeSkillScore(readingScore);
    const normalizedWriting = AssessmentResult.normalizeSkillScore(writingScore);
    if (
      normalizedListening === null &&
      normalizedSpeaking === null &&
      normalizedReading === null &&
      normalizedWriting === null
    ) {
      throw new ValidationError('Cần nhập điểm cho ít nhất 1 kỹ năng.', 'score');
    }

    this.#id = id;
    this.#submissionId = submissionId;
    this.#gradedBy = gradedBy;
    this.#listeningScore = normalizedListening;
    this.#speakingScore = normalizedSpeaking;
    this.#readingScore = normalizedReading;
    this.#writingScore = normalizedWriting;
    this.#feedback = typeof feedback === 'string' && feedback.trim() ? feedback.trim() : null;
    this.#revisionCount = Number(revisionCount);
    this.#gradedAt = gradedAt;
    this.#updatedAt = updatedAt;
  }

  static normalizeSkillScore(score) {
    if (score === null || score === undefined) return null;
    if (typeof score === 'string' && score.trim() === '') return null;
    if (typeof score === 'boolean') {
      throw new ValidationError('Điểm từng kỹ năng phải là số trong khoảng 0.0 – 10.0.', 'score');
    }
    const n = Number(score);
    if (!Number.isFinite(n) || n < 0 || n > 10) {
      throw new ValidationError('Điểm từng kỹ năng phải nằm trong khoảng 0.0 – 10.0.', 'score');
    }
    return n;
  }

  static validateSkillScore(score) {
    AssessmentResult.normalizeSkillScore(score);
  }

  get id() { return this.#id; }
  get submissionId() { return this.#submissionId; }
  get gradedBy() { return this.#gradedBy; }
  get listeningScore() { return this.#listeningScore; }
  get speakingScore() { return this.#speakingScore; }
  get readingScore() { return this.#readingScore; }
  get writingScore() { return this.#writingScore; }
  get feedback() { return this.#feedback; }
  get revisionCount() { return this.#revisionCount; }
  get gradedAt() { return this.#gradedAt; }
  get updatedAt() { return this.#updatedAt; }

  getAverageScore() {
    const scores = [
      this.#listeningScore,
      this.#speakingScore,
      this.#readingScore,
      this.#writingScore,
    ].filter((s) => s !== null);
    if (scores.length === 0) return 0;
    const sum = scores.reduce((acc, s) => acc + s, 0);
    return Number((sum / scores.length).toFixed(1));
  }

  reviseScores(
    { listeningScore, speakingScore, readingScore, writingScore, feedback },
    now = new Date().toISOString()
  ) {
    const nextListening = listeningScore !== undefined ? AssessmentResult.normalizeSkillScore(listeningScore) : this.#listeningScore;
    const nextSpeaking = speakingScore !== undefined ? AssessmentResult.normalizeSkillScore(speakingScore) : this.#speakingScore;
    const nextReading = readingScore !== undefined ? AssessmentResult.normalizeSkillScore(readingScore) : this.#readingScore;
    const nextWriting = writingScore !== undefined ? AssessmentResult.normalizeSkillScore(writingScore) : this.#writingScore;
    if (
      nextListening === null &&
      nextSpeaking === null &&
      nextReading === null &&
      nextWriting === null
    ) {
      throw new ValidationError('Cần giữ lại điểm cho ít nhất 1 kỹ năng.', 'score');
    }

    this.#listeningScore = nextListening;
    this.#speakingScore = nextSpeaking;
    this.#readingScore = nextReading;
    this.#writingScore = nextWriting;
    if (feedback !== undefined) this.#feedback = typeof feedback === 'string' && feedback.trim() ? feedback.trim() : null;
    this.#revisionCount += 1;
    this.#updatedAt = now;
  }

  toDTO() {
    return {
      id: this.#id,
      submissionId: this.#submissionId,
      gradedBy: this.#gradedBy,
      listeningScore: this.#listeningScore,
      speakingScore: this.#speakingScore,
      readingScore: this.#readingScore,
      writingScore: this.#writingScore,
      averageScore: this.getAverageScore(),
      feedback: this.#feedback,
      revisionCount: this.#revisionCount,
      gradedAt: this.#gradedAt,
      updatedAt: this.#updatedAt,
    };
  }
}

/** T12: Trao đổi 1-1 sau trả kết quả (CR — Chỉ ghi thêm khi bài đã GRADED) */
export class ResultDiscussion {
  #id;
  #resultId;
  #senderId;
  #content;
  #createdAt;

  constructor({ id, resultId, senderId, content, createdAt = new Date().toISOString(), submissionStatus }) {
    if (submissionStatus !== SubmissionStatus.GRADED) {
      throw new BusinessRuleError('Luồng trao đổi thắc mắc chỉ mở khi bài đã ở trạng thái Đã chấm (GRADED).');
    }
    if (!id) throw new ValidationError('Thiếu mã trao đổi.', 'id');
    if (!resultId || !senderId) throw new ValidationError('Thiếu liên kết kết quả hoặc người gửi.');
    if (typeof content !== 'string' || content.trim().length < 2) {
      throw new ValidationError('Nội dung trao đổi tối thiểu 2 ký tự.', 'content');
    }

    this.#id = id;
    this.#resultId = resultId;
    this.#senderId = senderId;
    this.#content = content.trim();
    this.#createdAt = createdAt;
  }

  /** Tái tạo thực thể đã lưu trong CSDL (chỉ dùng cho tầng Adapter hydrate dữ liệu lịch sử). */
  static fromPersistence({ id, resultId, senderId, content, createdAt }) {
    return new ResultDiscussion({
      id,
      resultId,
      senderId,
      content,
      createdAt,
      submissionStatus: SubmissionStatus.GRADED,
    });
  }

  get id() { return this.#id; }
  get resultId() { return this.#resultId; }
  get senderId() { return this.#senderId; }
  get content() { return this.#content; }
  get createdAt() { return this.#createdAt; }

  toDTO() {
    return {
      id: this.#id,
      resultId: this.#resultId,
      senderId: this.#senderId,
      content: this.#content,
      createdAt: this.#createdAt,
    };
  }
}
