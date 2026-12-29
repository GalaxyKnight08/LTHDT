import { CertificateStatus, EnrollmentStatus, SubmissionStatus, UserRole } from '../domain/enums/LmsEnums.js';
import { AuthorizationError } from '../domain/errors/DomainErrors.js';

/**
 * BLL Service cho nhóm Báo cáo & Thống kê đào tạo (F1.5.2 – F1.5.5) + Tiện ích xuất CSV UTF-8 BOM.
 * Hoàn toàn thuần JS (0 DOM), dễ kiểm chứng tự động ở Node Headless Tests.
 */
export class ReportService {
  #userRepo;
  #courseRepo;
  #classRepo;
  #enrollmentRepo;
  #lessonRepo;
  #progressRepo;
  #assessmentRepo;
  #submissionRepo;
  #resultRepo;
  #discussionRepo;
  #certificateRepo;
  #timelyGradingDays;
  #clock;

  constructor({
    userRepo,
    courseRepo,
    classRepo,
    enrollmentRepo,
    lessonRepo,
    progressRepo,
    assessmentRepo,
    submissionRepo,
    resultRepo,
    discussionRepo,
    certificateRepo,
    timelyGradingDays = 5,
    clock = () => new Date(),
  }) {
    this.#userRepo = userRepo;
    this.#courseRepo = courseRepo;
    this.#classRepo = classRepo;
    this.#enrollmentRepo = enrollmentRepo;
    this.#lessonRepo = lessonRepo;
    this.#progressRepo = progressRepo;
    this.#assessmentRepo = assessmentRepo;
    this.#submissionRepo = submissionRepo;
    this.#resultRepo = resultRepo;
    this.#discussionRepo = discussionRepo;
    this.#certificateRepo = certificateRepo;
    this.#timelyGradingDays = timelyGradingDays;
    this.#clock = clock;
  }

  #assertStaff(actor) {
    if (!actor || actor.role === UserRole.STUDENT) {
      throw new AuthorizationError('Chỉ Admin hoặc Giảng viên mới được truy cập báo cáo lớp học.');
    }
  }

  #assertAdmin(actor) {
    if (!actor || actor.role !== UserRole.ADMIN) {
      throw new AuthorizationError('Báo cáo này chỉ dành riêng cho Quản trị viên (Admin).');
    }
  }

  #isInDateRange(isoDate, fromDate, toDate) {
    if (!isoDate) return false;
    const ts = new Date(isoDate).getTime();
    if (fromDate) {
      const fromTs = new Date(`${fromDate}T00:00:00.000Z`).getTime();
      if (ts < fromTs) return false;
    }
    if (toDate) {
      const toTs = new Date(`${toDate}T23:59:59.999Z`).getTime();
      if (ts > toTs) return false;
    }
    return true;
  }

  // --- F1.5.2: Báo cáo bảng điểm và kết quả hoàn thành theo lớp [AD, GV] ---
  async getGradebookReport(actor, { courseId = '', classId = '', assessmentId = '' } = {}) {
    this.#assertStaff(actor);
    const [courses, users, classes, enrollments, assessments, submissions, results] = await Promise.all([
      this.#courseRepo.findAll(),
      this.#userRepo.findAll(),
      this.#classRepo.findAll(),
      this.#enrollmentRepo.findAll(),
      this.#assessmentRepo.findAll(),
      this.#submissionRepo.findAll(),
      this.#resultRepo.findAll(),
    ]);
    const coursesById = new Map(courses.map((c) => [c.id, c]));
    const usersById = new Map(users.map((u) => [u.id, u]));

    const accessibleClasses = classes.filter((cls) => {
      if (actor.role === UserRole.TEACHER && cls.teacherId !== actor.id) return false;
      if (courseId && cls.courseId !== courseId) return false;
      if (classId && cls.id !== classId) return false;
      return true;
    });

    const rows = [];
    let submittedTotal = 0;
    let gradedTotal = 0;

    for (const cls of accessibleClasses) {
      const course = coursesById.get(cls.courseId);
      const classAssessments = assessments.filter(
        (a) => a.classId === cls.id && (!assessmentId || a.id === assessmentId)
      );
      const targetAssessment =
        classAssessments.find((a) => a.isFinalExam) ||
        classAssessments[0] ||
        null;

      const classEnrollments = enrollments.filter(
        (e) => e.classId === cls.id && e.status !== EnrollmentStatus.DROPPED
      );

      for (const enr of classEnrollments) {
        const student = usersById.get(enr.studentId);
        let sub = null;
        let res = null;
        if (targetAssessment) {
          sub = submissions.find((s) => s.assessmentId === targetAssessment.id && s.enrollmentId === enr.id) || null;
          if (sub && sub.status !== SubmissionStatus.IN_PROGRESS) {
            submittedTotal += 1;
            res = results.find((r) => r.submissionId === sub.id) || null;
            if (res) gradedTotal += 1;
          }
        }
        const overall = res ? res.getAverageScore() : null;
        const minScore = course?.minScore ?? 5.0;
        rows.push({
          enrollmentId: enr.id,
          classId: cls.id,
          classCode: cls.classCode,
          courseCode: course?.code ?? '',
          minScore,
          assessmentTitle: targetAssessment?.title ?? 'Chưa có bài kiểm tra',
          studentName: student?.fullName ?? 'Không rõ',
          studentPhone: student?.phone ?? '',
          studentEmail: student?.email ?? '',
          listening: res?.listeningScore ?? null,
          speaking: res?.speakingScore ?? null,
          reading: res?.readingScore ?? null,
          writing: res?.writingScore ?? null,
          overall,
          passed: overall !== null ? overall >= minScore : null,
          enrollmentStatus: enr.status,
        });
      }
    }

    const gradedRows = rows.filter((r) => r.overall !== null);
    const avgOverall =
      gradedRows.length === 0
        ? 0
        : Number((gradedRows.reduce((s, r) => s + r.overall, 0) / gradedRows.length).toFixed(1));
    const passedCount = gradedRows.filter((r) => r.passed).length;
    const passRatePercent =
      gradedRows.length === 0 ? 0 : Number(((passedCount / gradedRows.length) * 100).toFixed(1));

    return {
      metrics: {
        avgOverall,
        passedCount,
        gradedCount: gradedRows.length,
        totalStudents: rows.length,
        passRatePercent,
        submittedTotal,
        gradedTotal,
      },
      rows,
    };
  }

  // --- F1.5.3: Phân bố năng lực 4 kỹ năng & Tỷ lệ hoàn thành khóa học [AD, GV] ---
  async getSkillCompetencyReport(actor, { courseId = '', classId = '', classIds: filterClassIds = null, assessmentScope = 'ALL' } = {}) {
    this.#assertStaff(actor);
    const [courses, users, allClasses, assessments, submissions, enrollments, lessons, progressRows, results] =
      await Promise.all([
        this.#courseRepo.findAll(),
        this.#userRepo.findAll(),
        this.#classRepo.findAll(),
        this.#assessmentRepo.findAll(),
        this.#submissionRepo.findAll(),
        this.#enrollmentRepo.findAll(),
        this.#lessonRepo.findAll(),
        this.#progressRepo.findAll(),
        this.#resultRepo.findAll(),
      ]);
    const coursesById = new Map(courses.map((c) => [c.id, c]));
    const usersById = new Map(users.map((u) => [u.id, u]));
    const hasExplicitClassList = Array.isArray(filterClassIds);
    const explicitClassSet = hasExplicitClassList ? new Set(filterClassIds) : null;
    const classes = allClasses.filter((cls) => {
      if (actor.role === UserRole.TEACHER && cls.teacherId !== actor.id) return false;
      if (hasExplicitClassList) return explicitClassSet.has(cls.id);
      if (courseId && cls.courseId !== courseId) return false;
      if (classId && cls.id !== classId) return false;
      return true;
    });

    const matchesScope = (asm) => {
      if (!asm) return false;
      if (assessmentScope === 'HOMEWORK') return asm.type === 'HOMEWORK';
      if (assessmentScope === 'QUIZ_EXAM') return asm.type === 'QUIZ_EXAM';
      if (assessmentScope === 'FINAL_EXAM') return Boolean(asm.isFinalExam);
      return true;
    };

    const classIds = new Set(classes.map((c) => c.id));
    const classesById = new Map(classes.map((c) => [c.id, c]));
    const assessmentsById = new Map(assessments.map((a) => [a.id, a]));
    const submissionsById = new Map(submissions.map((s) => [s.id, s]));
    const enrollmentsById = new Map(enrollments.map((e) => [e.id, e]));

    const SKILL_DEFS = [
      { key: 'listening', field: 'listeningScore', label: 'Listening (Nghe hiểu)' },
      { key: 'speaking', field: 'speakingScore', label: 'Speaking (Nói)' },
      { key: 'reading', field: 'readingScore', label: 'Reading (Đọc học thuật)' },
      { key: 'writing', field: 'writingScore', label: 'Writing (Viết học thuật)' },
    ];

    const skillSamples = {
      listening: [],
      speaking: [],
      reading: [],
      writing: [],
    };
    const classSkillSamples = new Map(
      classes.map((c) => [c.id, { listening: [], speaking: [], reading: [], writing: [], overall: [], submissionIds: new Set() }])
    );
    const matchedSubmissionIds = new Set();
    const supportMap = new Map();

    const avgOf = (arr) => (arr.length === 0 ? 0 : Number((arr.reduce((s, n) => s + n, 0) / arr.length).toFixed(1)));
    const avgNullable = (arr) => (arr.length === 0 ? null : avgOf(arr));
    const medianOf = (arr) => {
      if (arr.length === 0) return null;
      const sorted = [...arr].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const val = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
      return Number(val.toFixed(1));
    };

    for (const res of results) {
      const sub = submissionsById.get(res.submissionId);
      const asm = sub ? assessmentsById.get(sub.assessmentId) : null;
      if (!asm || !classIds.has(asm.classId) || !matchesScope(asm)) continue;

      const cls = classesById.get(asm.classId);
      const course = cls ? coursesById.get(cls.courseId) : null;
      const minScore = course?.minScore ?? 5.0;
      const clsBucket = classSkillSamples.get(asm.classId);

      let hasAnyValidScore = false;
      const weakInResult = [];

      for (const def of SKILL_DEFS) {
        const raw = res[def.field];
        if (raw === null || raw === undefined || !Number.isFinite(Number(raw))) continue;
        const score = Number(raw);
        hasAnyValidScore = true;
        skillSamples[def.key].push({ score, minScore });
        clsBucket?.[def.key].push(score);
        if (score < minScore) {
          weakInResult.push({ key: def.key, label: def.label.split(' ')[0], score });
        }
      }

      if (!hasAnyValidScore) continue;
      matchedSubmissionIds.add(res.submissionId);
      clsBucket?.submissionIds.add(res.submissionId);
      const overall = res.getAverageScore();
      if (overall !== null && Number.isFinite(overall)) {
        clsBucket?.overall.push(overall);
      }

      const enr = enrollmentsById.get(sub.enrollmentId);
      if (enr && enr.status !== EnrollmentStatus.DROPPED && weakInResult.length > 0) {
        const worst = weakInResult.reduce((a, b) => (a.score <= b.score ? a : b));
        const existing = supportMap.get(enr.id);
        const gradedTs = new Date(res.gradedAt || sub.submittedAt || 0).getTime();
        if (!existing || worst.score < existing.weakestScore || (worst.score === existing.weakestScore && gradedTs > existing._gradedTs)) {
          const student = usersById.get(enr.studentId);
          const pubLessons = lessons.filter((l) => l.classId === cls.id && l.isPublished);
          const doneCount = progressRows.filter((p) => p.enrollmentId === enr.id && p.isCompleted).length;
          const lessonPercent =
            pubLessons.length === 0 ? 0 : Math.min(100, Math.round((doneCount / pubLessons.length) * 100));

          supportMap.set(enr.id, {
            enrollmentId: enr.id,
            studentId: enr.studentId,
            studentName: student?.fullName ?? 'Không rõ',
            studentPhone: student?.phone ?? '',
            studentEmail: student?.email ?? '',
            classId: cls.id,
            classCode: cls.classCode,
            minScore,
            assessmentTitle: asm.title,
            weakestSkillLabel: worst.label,
            weakestScore: worst.score,
            weakSkills: weakInResult.sort((a, b) => a.score - b.score),
            latestOverall: overall,
            latestResultId: res.id,
            lessonPercent,
            _gradedTs: gradedTs,
          });
        }
      }
    }

    const skillAverages = {
      listening: avgOf(skillSamples.listening.map((x) => x.score)),
      speaking: avgOf(skillSamples.speaking.map((x) => x.score)),
      reading: avgOf(skillSamples.reading.map((x) => x.score)),
      writing: avgOf(skillSamples.writing.map((x) => x.score)),
      sampleCount: matchedSubmissionIds.size,
    };

    let totalSkillScores = 0;
    let totalPassedSkillScores = 0;

    const skillStats = SKILL_DEFS.map((def) => {
      const entries = skillSamples[def.key];
      const scores = entries.map((x) => x.score);
      const count = scores.length;
      const passCount = entries.filter((x) => x.score >= x.minScore).length;
      const failCount = count - passCount;
      const avgGap = count === 0 ? null : Number((entries.reduce((sum, x) => sum + (x.score - x.minScore), 0) / count).toFixed(2));
      totalSkillScores += count;
      totalPassedSkillScores += passCount;

      const bands = {
        below5: scores.filter((s) => s < 5).length,
        avg5_64: scores.filter((s) => s >= 5 && s < 6.5).length,
        good65_79: scores.filter((s) => s >= 6.5 && s < 8).length,
        excellent8: scores.filter((s) => s >= 8).length,
      };

      return {
        key: def.key,
        shortLabel: def.label.split(' ')[0],
        label: def.label,
        count,
        hasData: count > 0,
        avg: avgOf(scores),
        median: medianOf(scores),
        min: count === 0 ? null : Number(Math.min(...scores).toFixed(1)),
        max: count === 0 ? null : Number(Math.max(...scores).toFixed(1)),
        passCount,
        failCount,
        avgGap,
        passRatePercent: count === 0 ? 0 : Number(((passCount / count) * 100).toFixed(1)),
        bands,
      };
    });

    const skillsWithData = skillStats.filter((s) => s.hasData);
    // Dùng chung một hàm xếp hạng cho cả Kỹ năng mạnh nhất và Kỹ năng cần ưu tiên
    // (tránh nghịch lý Simpson khi gộp khóa khác min_score):
    // 1) Tỷ lệ đạt chuẩn (%) -> 2) Độ lệch TB so với chuẩn (score - minScore) -> 3) Điểm TB thô.
    const compareSkillRank = (a, b) => {
      if (a.passRatePercent !== b.passRatePercent) return a.passRatePercent - b.passRatePercent;
      if ((a.avgGap ?? 0) !== (b.avgGap ?? 0)) return (a.avgGap ?? 0) - (b.avgGap ?? 0);
      return a.avg - b.avg;
    };
    const strongestSkill =
      skillsWithData.length === 0
        ? null
        : skillsWithData.reduce((best, cur) => (compareSkillRank(cur, best) > 0 ? cur : best));
    const weakestSkill =
      skillsWithData.length === 0
        ? null
        : skillsWithData.reduce((worst, cur) => (compareSkillRank(cur, worst) < 0 ? cur : worst));

    const classBreakdown = classes.map((cls) => {
      const course = coursesById.get(cls.courseId);
      const teacher = usersById.get(cls.teacherId);
      const enrs = enrollments.filter((e) => e.classId === cls.id && e.status !== EnrollmentStatus.DROPPED);
      const completedCount = enrs.filter((e) => e.status === EnrollmentStatus.COMPLETED).length;
      const pubLessons = lessons.filter((l) => l.classId === cls.id && l.isPublished);
      const avgLessonPercent =
        enrs.length === 0 || pubLessons.length === 0
          ? 0
          : Math.round(
              enrs.reduce((acc, e) => {
                const done = progressRows.filter((p) => p.enrollmentId === e.id && p.isCompleted).length;
                return acc + Math.min(100, (done / pubLessons.length) * 100);
              }, 0) / enrs.length
            );
      const bucket = classSkillSamples.get(cls.id);

      return {
        classId: cls.id,
        classCode: cls.classCode,
        className: cls.className,
        courseId: cls.courseId,
        courseName: course?.name ?? '',
        teacherName: teacher?.fullName ?? '',
        minScore: course?.minScore ?? 5.0,
        studentCount: enrs.length,
        completedCount,
        completionRatePercent: enrs.length === 0 ? 0 : Number(((completedCount / enrs.length) * 100).toFixed(1)),
        avgLessonPercent,
        gradedCount: bucket ? bucket.submissionIds.size : 0,
        listeningAvg: bucket ? avgNullable(bucket.listening) : null,
        speakingAvg: bucket ? avgNullable(bucket.speaking) : null,
        readingAvg: bucket ? avgNullable(bucket.reading) : null,
        writingAvg: bucket ? avgNullable(bucket.writing) : null,
        overallAvg: bucket ? avgNullable(bucket.overall) : null,
      };
    });

    const supportStudents = [...supportMap.values()]
      .sort((a, b) => a.weakestScore - b.weakestScore || a.studentName.localeCompare(b.studentName, 'vi'))
      .map(({ _gradedTs, ...rest }) => rest);

    const uniqueMinScores = [...new Set(classes.map((c) => coursesById.get(c.courseId)?.minScore).filter((v) => v !== undefined))];
    const distinctCourseIds = [...new Set(classes.map((c) => c.courseId))];
    const scopeMeta = {
      distinctCourseCount: distinctCourseIds.length,
      isMixedScope: distinctCourseIds.length > 1,
      hasMixedMinScore: uniqueMinScores.length > 1,
      selectedClassId: classId || (classes.length === 1 ? classes[0].id : null),
      selectedCourseId: courseId || (distinctCourseIds.length === 1 ? distinctCourseIds[0] : null),
    };

    // Chỉ số cân bằng: Tiếp nhận (Listening + Reading) vs Sản sinh (Speaking + Writing)
    const receptiveScores = [...skillSamples.listening, ...skillSamples.reading].map((x) => x.score);
    const productiveScores = [...skillSamples.speaking, ...skillSamples.writing].map((x) => x.score);
    const hasBothSides = receptiveScores.length > 0 && productiveScores.length > 0;
    const receptiveAvg = receptiveScores.length > 0 ? avgOf(receptiveScores) : null;
    const productiveAvg = productiveScores.length > 0 ? avgOf(productiveScores) : null;
    const gap = hasBothSides ? Number((receptiveAvg - productiveAvg).toFixed(1)) : null;
    let balanceStatus = 'INSUFFICIENT_DATA';
    if (hasBothSides) {
      if (Math.abs(gap) < 0.8) balanceStatus = 'BALANCED';
      else if (gap > 0) balanceStatus = 'RECEPTIVE_HIGHER';
      else balanceStatus = 'PRODUCTIVE_HIGHER';
    }
    const skillBalance = {
      receptiveAvg,
      receptiveCount: receptiveScores.length,
      productiveAvg,
      productiveCount: productiveScores.length,
      gap,
      status: balanceStatus,
    };

    // Helper gom trung bình 4 kỹ năng cho 1 tập lớp / điều kiện bài đánh giá
    const computeRadarProfile = (targetClassIds, predicate) => {
      const b = { listening: [], speaking: [], reading: [], writing: [] };
      const subIds = new Set();
      for (const res of results) {
        const sub = submissionsById.get(res.submissionId);
        const asm = sub ? assessmentsById.get(sub.assessmentId) : null;
        if (!asm || !targetClassIds.has(asm.classId) || !predicate(asm)) continue;
        let any = false;
        for (const def of SKILL_DEFS) {
          const raw = res[def.field];
          if (raw === null || raw === undefined || !Number.isFinite(Number(raw))) continue;
          b[def.key].push(Number(raw));
          any = true;
        }
        if (any) subIds.add(res.submissionId);
      }
      return {
        listening: avgOf(b.listening),
        speaking: avgOf(b.speaking),
        reading: avgOf(b.reading),
        writing: avgOf(b.writing),
        sampleCount: subIds.size,
      };
    };

    // Đường tham chiếu 1: Trung bình cùng khóa (trong phạm vi quyền của actor) khi chọn 1 lớp
    let courseBenchmark = null;
    if (classId && classes.length === 1) {
      const targetClass = classes[0];
      const peerClasses = allClasses.filter((cls) => {
        if (actor.role === UserRole.TEACHER && cls.teacherId !== actor.id) return false;
        return cls.courseId === targetClass.courseId;
      });
      if (peerClasses.length > 1) {
        const peerIds = new Set(peerClasses.map((c) => c.id));
        const profile = computeRadarProfile(peerIds, matchesScope);
        if (profile.sampleCount > 0) {
          courseBenchmark = {
            label: actor.role === UserRole.TEACHER ? 'TB các lớp phụ trách cùng khóa' : 'Trung bình toàn khóa',
            peerClassCount: peerClasses.length,
            ...profile,
          };
        }
      }
    }

    // Đường tham chiếu 2: So sánh Bài tập thường xuyên (Pre) vs Kỳ thi cuối kỳ (Post)
    const hwProfile = computeRadarProfile(classIds, (asm) => asm.type === 'HOMEWORK');
    const finalProfile = computeRadarProfile(classIds, (asm) => Boolean(asm.isFinalExam));
    const prePost = {
      available: hwProfile.sampleCount > 0 && finalProfile.sampleCount > 0,
      homework: hwProfile,
      finalExam: finalProfile,
    };

    const comparison = { courseBenchmark, prePost };

    const toSkillHighlight = (s) =>
      s
        ? {
            key: s.key,
            label: s.shortLabel,
            avg: s.avg,
            avgGap: s.avgGap,
            passRatePercent: s.passRatePercent,
            passCount: s.passCount,
            failCount: s.failCount,
            count: s.count,
          }
        : null;

    const highlights = {
      strongestSkill: toSkillHighlight(strongestSkill),
      weakestSkill: toSkillHighlight(weakestSkill),
      avgPassRatePercent:
        totalSkillScores === 0 ? 0 : Number(((totalPassedSkillScores / totalSkillScores) * 100).toFixed(1)),
      totalSkillScores,
      totalPassedSkillScores,
      supportStudentCount: supportStudents.length,
      minScoreReference: uniqueMinScores.length === 1 ? uniqueMinScores[0] : null,
      sampleCount: matchedSubmissionIds.size,
      assessmentScope,
    };

    return { skillAverages, skillStats, highlights, scopeMeta, skillBalance, comparison, classBreakdown, supportStudents };
  }

  // --- F1.5.4: Thống kê cấp phát và thu hồi chứng chỉ theo kỳ [AD] ---
  async getCertificateStatsReport(actor, { fromDate = '', toDate = '' } = {}) {
    this.#assertAdmin(actor);
    const items = (await this.#certificateRepo.findAll())
      .filter((c) => this.#isInDateRange(c.issuedAt, fromDate, toDate))
      .sort((a, b) => new Date(b.issuedAt) - new Date(a.issuedAt))
      .map((c) => c.toDTO());

    const total = items.length;
    const issuedCount = items.filter((c) => c.status === CertificateStatus.ISSUED).length;
    const revokedCount = items.filter((c) => c.status === CertificateStatus.REVOKED).length;
    const issuedPercent = total === 0 ? 0 : Number(((issuedCount / total) * 100).toFixed(1));

    return {
      metrics: { total, issuedCount, revokedCount, issuedPercent },
      rows: items,
    };
  }

  // --- F1.5.5: Báo cáo giám sát hoạt động giảng dạy (frm019b, frm019c) [AD] ---
  async getTeachingKpiReport(actor, { fromDate = '', toDate = '', courseId = '', classId = '', teacherId = '' } = {}) {
    this.#assertAdmin(actor);
    const nowMs = this.#clock().getTime();
    const timelyMs = this.#timelyGradingDays * 24 * 60 * 60 * 1000;

    const [users, allClasses, assessments, submissions, results, discussions] =
      await Promise.all([
        this.#userRepo.findAll(),
        this.#classRepo.findAll(),
        this.#assessmentRepo.findAll(),
        this.#submissionRepo.findAll(),
        this.#resultRepo.findAll(),
        this.#discussionRepo.findAll(),
      ]);
    const usersById = new Map(users.map((u) => [u.id, u]));
    const filteredClasses = allClasses.filter((cls) => {
      if (courseId && cls.courseId !== courseId) return false;
      if (classId && cls.id !== classId) return false;
      if (teacherId && cls.teacherId !== teacherId) return false;
      return true;
    });

    // frm019b: (Số T08 đã chấm 100% bài thực nộp và max(T11.graded_at) <= T08.due_at + 5d / Tổng T08 đã nộp thành công & due_at <= now)
    const frm019bRows = [];
    let totalOnTimeB = 0;
    let totalSubmittedAssessmentsB = 0;

    // frm019c: AVG(t_GV_phan_hoi_dau - t_HV_dat_cau_hoi) theo T12
    const frm019cRows = [];
    const allResponseHours = [];

    for (const cls of filteredClasses) {
      const teacher = usersById.get(cls.teacherId);
      const teacherName = teacher?.fullName ?? 'Không rõ';

      // --- frm019b per class ---
      const clsAssessments = assessments.filter((a) => {
        if (a.classId !== cls.id) return false;
        const dueMs = new Date(a.dueAt).getTime();
        if (dueMs > nowMs) return false; // chỉ tính đề đã kết thúc hạn nộp (due_at <= hiện tại)
        if (fromDate || toDate) {
          return this.#isInDateRange(a.dueAt, fromDate, toDate);
        }
        return true;
      });

      let clsEligible = 0;
      let clsOnTime = 0;

      for (const asm of clsAssessments) {
        // Chỉ xét bài đã nộp thành công (SUBMITTED, AUTO_SUBMITTED, GRADED) — bỏ qua IN_PROGRESS & HV không nộp
        const actualSubmitted = submissions.filter(
          (s) => s.assessmentId === asm.id && s.status !== SubmissionStatus.IN_PROGRESS
        );
        if (actualSubmitted.length === 0) continue;

        clsEligible += 1;
        totalSubmittedAssessmentsB += 1;

        const asmResults = actualSubmitted.map((s) => results.find((r) => r.submissionId === s.id));
        const allGraded = asmResults.every((r) => Boolean(r));
        if (!allGraded) continue;

        const maxGradedMs = Math.max(...asmResults.map((r) => new Date(r.gradedAt).getTime()));
        const deadlineMs = new Date(asm.dueAt).getTime() + timelyMs;
        if (maxGradedMs <= deadlineMs) {
          clsOnTime += 1;
          totalOnTimeB += 1;
        }
      }

      if (clsEligible > 0) {
        frm019bRows.push({
          teacherId: cls.teacherId,
          teacherName,
          classId: cls.id,
          classCode: cls.classCode,
          onTimeCount: clsOnTime,
          totalSubmittedAssessments: clsEligible,
          ratePercent: Number(((clsOnTime / clsEligible) * 100).toFixed(1)),
        });
      }

      // --- frm019c per class ---
      const clsAssessmentIds = new Set(assessments.filter((a) => a.classId === cls.id).map((a) => a.id));
      const clsSubmissionIds = new Set(
        submissions.filter((s) => clsAssessmentIds.has(s.assessmentId)).map((s) => s.id)
      );
      const clsResults = results.filter((r) => clsSubmissionIds.has(r.submissionId));
      const clsHours = [];

      for (const res of clsResults) {
        const thread = discussions
          .filter((d) => d.resultId === res.id)
          .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
        const firstStudentMsg = thread.find((d) => usersById.get(d.senderId)?.role === UserRole.STUDENT);
        if (!firstStudentMsg) continue;
        const firstStudentTs = new Date(firstStudentMsg.createdAt).getTime();
        const firstTeacherReply = thread.find(
          (d) => d.senderId === cls.teacherId && new Date(d.createdAt).getTime() >= firstStudentTs
        );
        if (!firstTeacherReply) continue;
        if (fromDate || toDate) {
          if (!this.#isInDateRange(firstStudentMsg.createdAt, fromDate, toDate)) continue;
        }
        const diffHours = (new Date(firstTeacherReply.createdAt).getTime() - firstStudentTs) / 3600000;
        clsHours.push(diffHours);
        allResponseHours.push(diffHours);
      }

      if (clsHours.length > 0) {
        const avgH = Number((clsHours.reduce((s, h) => s + h, 0) / clsHours.length).toFixed(1));
        frm019cRows.push({
          teacherId: cls.teacherId,
          teacherName,
          classId: cls.id,
          classCode: cls.classCode,
          answeredThreadCount: clsHours.length,
          avgResponseHours: avgH,
        });
      }
    }

    const timelyGradingRatePercent =
      totalSubmittedAssessmentsB === 0
        ? 0
        : Number(((totalOnTimeB / totalSubmittedAssessmentsB) * 100).toFixed(1));
    const avgDiscussionResponseHours =
      allResponseHours.length === 0
        ? 0
        : Number((allResponseHours.reduce((s, h) => s + h, 0) / allResponseHours.length).toFixed(1));

    return {
      frm019b: {
        summaryPercent: timelyGradingRatePercent,
        onTimeCount: totalOnTimeB,
        totalSubmittedAssessments: totalSubmittedAssessmentsB,
        rows: frm019bRows,
      },
      frm019c: {
        avgResponseHours: avgDiscussionResponseHours,
        answeredThreadCount: allResponseHours.length,
        rows: frm019cRows,
      },
    };
  }

  static formatCsvUtf8Bom(headers, rows) {
    const escapeCell = (val) => {
      const s = val === null || val === undefined ? '' : String(val);
      return `"${s.replace(/"/g, '""')}"`;
    };
    const lines = [
      headers.map(escapeCell).join(','),
      ...rows.map((r) => r.map(escapeCell).join(',')),
    ];
    return '\uFEFF' + lines.join('\r\n');
  }
}
