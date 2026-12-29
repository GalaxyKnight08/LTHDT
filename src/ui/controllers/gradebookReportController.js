import { UserRole } from '../../domain/enums/LmsEnums.js';
import { bootstrapProtectedPage, matchesRealtimeTables, runPageInit } from '../shared/appShell.js';
import { downloadCsvFile, triggerPrintPdfReport } from '../shared/exportUtils.js';
import { escapeHtml } from '../shared/toast.js';

let ctx = null;
let currentRows = [];

async function renderReport() {
  const courseId = document.getElementById('filter-course').value;
  const classId = document.getElementById('filter-class').value;
  const assessmentId = document.getElementById('filter-assessment').value;

  const rep = await ctx.container.services.reportService.getGradebookReport(ctx.currentUser, {
    courseId,
    classId,
    assessmentId,
  });
  currentRows = rep.rows;

  document.getElementById('m-avg').textContent = String(rep.metrics.avgOverall);
  document.getElementById('m-pass-rate').textContent = `${rep.metrics.passRatePercent}%`;
  document.getElementById('m-pass-note').textContent = `${rep.metrics.passedCount} / ${rep.metrics.gradedCount} học viên đã chấm đạt chuẩn`;
  document.getElementById('m-graded').textContent = `${rep.metrics.gradedTotal} / ${rep.metrics.submittedTotal}`;

  const tbody = document.getElementById('gradebook-tbody');
  if (rep.rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="p-6 text-center text-light-on-surface-variant">Không có dữ liệu bảng điểm khớp bộ lọc.</td></tr>`;
    return;
  }

  tbody.innerHTML = rep.rows
    .map((r) => {
      const resBadge =
        r.passed === null
          ? `<span class="px-2 py-0.5 rounded-sm bg-light-surface-container-high font-label text-label-sm">Chưa chấm</span>`
          : r.passed
            ? `<span class="px-2 py-0.5 rounded-sm bg-light-secondary-container text-light-on-secondary-container font-label text-label-sm">Đạt chuẩn (≥${r.minScore})</span>`
            : `<span class="px-2 py-0.5 rounded-sm bg-light-error-container text-light-on-error-container font-label text-label-sm">Chưa đạt (&lt;${r.minScore})</span>`;
      return `
        <tr class="hover:bg-light-surface-container-low">
          <td class="px-gutter-lg py-3">
            <div class="font-label text-label-lg text-light-on-surface">${escapeHtml(r.studentName)}</div>
            <div class="font-mono text-[12px] text-light-on-surface-variant">${escapeHtml(r.classCode)} · ${escapeHtml(r.assessmentTitle)}</div>
          </td>
          <td class="px-gutter-md py-3 font-mono text-mono-md tabular-nums">${r.listening ?? '—'}</td>
          <td class="px-gutter-md py-3 font-mono text-mono-md tabular-nums">${r.speaking ?? '—'}</td>
          <td class="px-gutter-md py-3 font-mono text-mono-md tabular-nums">${r.reading ?? '—'}</td>
          <td class="px-gutter-md py-3 font-mono text-mono-md tabular-nums">${r.writing ?? '—'}</td>
          <td class="px-gutter-md py-3 font-mono text-mono-md text-light-primary tabular-nums">${r.overall ?? '—'}</td>
          <td class="px-gutter-lg py-3">${resBadge}</td>
        </tr>
      `;
    })
    .join('');
}

async function init() {
  const gradebookRtTables = ['assessments', 'submissions', 'assessment_results', 'enrollments'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'report-grades',
    allowedRoles: [UserRole.ADMIN, UserRole.TEACHER],
    realtimeTables: ['notifications', 'result_discussions', ...gradebookRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, gradebookRtTables)) return;
      await renderReport();
    },
  });
  if (!ctx) return;

  const [courses, classes, assessments] = await Promise.all([
    ctx.container.services.academicService.listCourses({}, ctx.currentUser),
    ctx.container.services.academicService.listClasses(ctx.currentUser),
    ctx.container.services.assessmentService.listAssessments(ctx.currentUser),
  ]);

  document.getElementById('filter-course').innerHTML = `<option value="">Tất cả khóa học</option>${courses
    .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.code)} · ${escapeHtml(c.name)}</option>`)
    .join('')}`;
  document.getElementById('filter-class').innerHTML = `<option value="">Tất cả lớp học</option>${classes
    .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.classCode)} · ${escapeHtml(c.teacherName)}</option>`)
    .join('')}`;
  document.getElementById('filter-assessment').innerHTML = `<option value="">Mặc định (Ưu tiên Thi cuối kỳ)</option>${assessments
    .map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.classCode)} · ${escapeHtml(a.title)}</option>`)
    .join('')}`;

  ['filter-course', 'filter-class', 'filter-assessment'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', renderReport);
  });

  document.getElementById('btn-export-csv')?.addEventListener('click', () => {
    downloadCsvFile(
      'bao-cao-bang-diem-lop.csv',
      ['Học viên', 'Lớp', 'Bài đánh giá', 'Listening', 'Speaking', 'Reading', 'Writing', 'Overall', 'Đạt chuẩn'],
      currentRows.map((r) => [
        r.studentName,
        r.classCode,
        r.assessmentTitle,
        r.listening ?? '',
        r.speaking ?? '',
        r.reading ?? '',
        r.writing ?? '',
        r.overall ?? '',
        r.passed === null ? 'Chưa chấm' : r.passed ? 'Đạt' : 'Chưa đạt',
      ])
    );
  });

  document.getElementById('btn-export-pdf')?.addEventListener('click', triggerPrintPdfReport);
  await renderReport();
}

runPageInit(init);
