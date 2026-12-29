import { UserRole } from '../../domain/enums/LmsEnums.js';
import { bootstrapProtectedPage, getTermDateDefaults, matchesRealtimeTables, runPageInit, setFieldError } from '../shared/appShell.js';
import { downloadCsvFile, triggerPrintPdfReport } from '../shared/exportUtils.js';
import { renderHorizontalBarChartSvg } from '../shared/svgCharts.js';
import { escapeHtml } from '../shared/toast.js';

let ctx = null;
let activeTab = 'b';
let latestReport = null;

async function renderKpi() {
  const fromEl = document.getElementById('f-from');
  const toEl = document.getElementById('f-to');
  const errEl = document.getElementById('err-kpi-date-range');
  const fromDate = fromEl.value;
  const toDate = toEl.value;
  const badRange = Boolean(fromDate && toDate && fromDate > toDate);
  setFieldError(toEl, errEl, badRange ? 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.' : '');
  if (badRange) return;
  latestReport = await ctx.container.services.reportService.getTeachingKpiReport(ctx.currentUser, {
    fromDate,
    toDate,
    courseId: document.getElementById('f-course').value,
    classId: document.getElementById('f-class').value,
    teacherId: document.getElementById('f-teacher').value,
  });

  ['b', 'c'].forEach((k) => {
    const btn = document.getElementById(`tab-${k}`);
    if (!btn) return;
    const isAct = k === activeTab;
    btn.setAttribute('aria-selected', String(isAct));
    btn.className = isAct
      ? 'px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-lg'
      : 'px-gutter-md py-2 rounded bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface-variant hover:bg-light-surface-container-low font-label text-label-lg';
  });

  const panel = document.getElementById('kpi-panel');

  if (activeTab === 'b') {
    const d = latestReport.frm019b;
    const chartSvg = renderHorizontalBarChartSvg(
      d.rows.map((r) => ({
        label: r.classCode,
        subLabel: r.teacherName,
        value: r.ratePercent,
        detailText: `${r.onTimeCount}/${r.totalSubmittedAssessments} đề`,
      })),
      { maxValue: 100, unit: '%', targetValue: 100, targetLabel: 'Chuẩn 100%', okColor: '#006872', alertColor: '#BA1A1A' }
    );
    panel.innerHTML = `
      <article class="rounded bg-light-surface-container-lowest border border-light-outline-variant p-4 sm:p-gutter-xl flex flex-wrap items-center justify-between gap-4">
        <div>
          <span class="font-label text-label-sm text-light-primary">CHỈ SỐ 1 · TIẾN ĐỘ CHẤM BÀI</span>
          <h2 class="font-headline text-headline-md mt-1">Tỷ lệ chấm hết bài đúng hạn (≤ 5 ngày)</h2>
          <p class="font-body text-body-md text-light-on-surface-variant">Đề đã chấm 100% bài nộp trong vòng 5 ngày sau hạn nộp = ${d.onTimeCount} / ${d.totalSubmittedAssessments} đề</p>
        </div>
        <span class="font-display text-display-lg text-light-secondary tabular-nums">${d.summaryPercent}%</span>
      </article>
      <article class="rounded bg-light-surface-container-lowest border border-light-outline-variant p-4 sm:p-gutter-lg flex flex-col gap-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="font-title text-title-md text-light-on-surface">Biểu đồ tỷ lệ chấm bài đúng hạn (≤ 5 ngày) theo lớp</h3>
          <div class="flex flex-wrap items-center gap-3 font-label text-label-sm text-light-on-surface-variant">
            <span class="inline-flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm inline-block" style="background:#006872"></span>≥75%</span>
            <span class="inline-flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm inline-block" style="background:#BA1A1A"></span>&lt;75%</span>
          </div>
        </div>
        ${chartSvg}
      </article>
      <div class="rounded bg-light-surface-container-lowest border border-light-outline-variant overflow-hidden">
        <div class="overflow-x-auto">
          <table class="w-full text-left border-collapse">
            <thead><tr class="border-b border-light-outline-variant bg-light-surface-container-low">
              <th class="px-gutter-lg py-3 font-label text-label-sm whitespace-nowrap">Giảng viên</th>
              <th class="px-gutter-md py-3 font-label text-label-sm whitespace-nowrap">Lớp</th>
              <th class="px-gutter-md py-3 font-label text-label-sm whitespace-nowrap">Đề chấm đúng hạn</th>
              <th class="px-gutter-md py-3 font-label text-label-sm whitespace-nowrap">Tổng đề đã hết hạn có bài nộp</th>
              <th class="px-gutter-lg py-3 font-label text-label-sm whitespace-nowrap">Tỷ lệ</th>
            </tr></thead>
            <tbody class="divide-y divide-light-outline-variant">
              ${
                d.rows.length === 0
                  ? `<tr><td colspan="5" class="p-6 text-center text-light-on-surface-variant">Không có đề kiểm tra/bài tập đã kết thúc có bài nộp trong kỳ.</td></tr>`
                  : d.rows
                      .map(
                        (r) => `<tr><td class="px-gutter-lg py-3 font-label text-label-lg whitespace-nowrap">${escapeHtml(r.teacherName)}</td><td class="px-gutter-md py-3 font-mono text-mono-md text-light-primary whitespace-nowrap">${escapeHtml(r.classCode)}</td><td class="px-gutter-md py-3 font-mono tabular-nums">${r.onTimeCount}</td><td class="px-gutter-md py-3 font-mono tabular-nums">${r.totalSubmittedAssessments}</td><td class="px-gutter-lg py-3 font-mono text-light-primary tabular-nums">${r.ratePercent}%</td></tr>`
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
  } else {
    const d = latestReport.frm019c;
    const maxHours = Math.max(8, ...d.rows.map((r) => Number(r.avgResponseHours) || 0)) * 1.15;
    const chartSvg = renderHorizontalBarChartSvg(
      d.rows.map((r) => ({
        label: r.classCode,
        subLabel: r.teacherName,
        value: r.avgResponseHours,
        detailText: `${r.answeredThreadCount} luồng hỏi đáp`,
      })),
      { maxValue: maxHours, unit: ' giờ', targetValue: 6, targetLabel: 'Ngưỡng 6h', lowerIsBetter: true }
    );
    panel.innerHTML = `
      <article class="rounded bg-light-surface-container-lowest border border-light-outline-variant p-4 sm:p-gutter-xl flex flex-wrap items-center justify-between gap-4">
        <div>
          <span class="font-label text-label-sm text-light-primary">CHỈ SỐ 2 · PHẢN HỒI THẮC MẮC</span>
          <h2 class="font-headline text-headline-md mt-1">Thời gian giải đáp trung bình sau chấm (giờ)</h2>
          <p class="font-body text-body-md text-light-on-surface-variant">Trung bình thời gian từ khi học viên đặt câu hỏi đến phản hồi đầu tiên (${d.answeredThreadCount} luồng trao đổi)</p>
        </div>
        <span class="font-display text-display-lg text-light-primary tabular-nums">${d.avgResponseHours} giờ</span>
      </article>
      <article class="rounded bg-light-surface-container-lowest border border-light-outline-variant p-4 sm:p-gutter-lg flex flex-col gap-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="font-title text-title-md text-light-on-surface">Biểu đồ thời gian phản hồi thắc mắc trung bình (càng ngắn càng tốt)</h3>
          <span class="font-label text-label-sm text-light-on-surface-variant">Xanh cyan: ≤ 6 giờ · Hổ phách: &gt; 6 giờ</span>
        </div>
        ${chartSvg}
      </article>
      <div class="rounded bg-light-surface-container-lowest border border-light-outline-variant overflow-hidden">
        <div class="overflow-x-auto">
          <table class="w-full text-left border-collapse">
            <thead><tr class="border-b border-light-outline-variant bg-light-surface-container-low">
              <th class="px-gutter-lg py-3 font-label text-label-sm whitespace-nowrap">Giảng viên</th>
              <th class="px-gutter-md py-3 font-label text-label-sm whitespace-nowrap">Lớp</th>
              <th class="px-gutter-md py-3 font-label text-label-sm whitespace-nowrap">Số luồng hỏi đáp</th>
              <th class="px-gutter-lg py-3 font-label text-label-sm whitespace-nowrap">Thời gian phản hồi TB</th>
            </tr></thead>
            <tbody class="divide-y divide-light-outline-variant">
              ${
                d.rows.length === 0
                  ? `<tr><td colspan="4" class="p-6 text-center text-light-on-surface-variant">Không có dữ liệu phản hồi trong kỳ.</td></tr>`
                  : d.rows
                      .map(
                        (r) => `<tr><td class="px-gutter-lg py-3 font-label text-label-lg whitespace-nowrap">${escapeHtml(r.teacherName)}</td><td class="px-gutter-md py-3 font-mono text-mono-md text-light-primary whitespace-nowrap">${escapeHtml(r.classCode)}</td><td class="px-gutter-md py-3 font-mono tabular-nums">${r.answeredThreadCount}</td><td class="px-gutter-lg py-3 font-mono text-light-secondary tabular-nums">${r.avgResponseHours} giờ</td></tr>`
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
  }
}

async function init() {
  const kpiRtTables = ['assessments', 'submissions', 'assessment_results', 'result_discussions'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'report-kpi',
    allowedRoles: [UserRole.ADMIN],
    realtimeTables: ['notifications', 'result_discussions', ...kpiRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, kpiRtTables)) return;
      await renderKpi();
    },
  });
  if (!ctx) return;

  const defaults = getTermDateDefaults();
  const fFrom = document.getElementById('f-from');
  const fTo = document.getElementById('f-to');
  if (fFrom && !fFrom.value) fFrom.value = defaults.fromDate;
  if (fTo && !fTo.value) fTo.value = defaults.toDate;

  const [courses, classes, teachers] = await Promise.all([
    ctx.container.services.academicService.listCourses({}, ctx.currentUser),
    ctx.container.services.academicService.listClasses(ctx.currentUser),
    ctx.container.services.academicService.listTeachers(),
  ]);

  document.getElementById('f-course').innerHTML = `<option value="">Tất cả</option>${courses
    .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.code)}</option>`)
    .join('')}`;
  document.getElementById('f-class').innerHTML = `<option value="">Tất cả</option>${classes
    .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.classCode)}</option>`)
    .join('')}`;
  document.getElementById('f-teacher').innerHTML = `<option value="">Tất cả</option>${teachers
    .map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.fullName)}</option>`)
    .join('')}`;

  ['f-from', 'f-to', 'f-course', 'f-class', 'f-teacher'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', renderKpi);
  });

  ['tab-b', 'tab-c'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', (e) => {
      activeTab = e.currentTarget.dataset.tab;
      renderKpi();
    });
  });

  document.getElementById('btn-export-csv')?.addEventListener('click', () => {
    if (!latestReport) return;
    if (activeTab === 'b') {
      downloadCsvFile(
        'kpi-frm019b-cham-bai-dung-han.csv',
        ['Giảng viên', 'Mã lớp', 'Đề chấm đúng hạn', 'Tổng đề đã nộp', 'Tỷ lệ (%)'],
        latestReport.frm019b.rows.map((r) => [r.teacherName, r.classCode, r.onTimeCount, r.totalSubmittedAssessments, r.ratePercent])
      );
    } else {
      downloadCsvFile(
        'kpi-frm019c-giai-dap-tb.csv',
        ['Giảng viên', 'Mã lớp', 'Số luồng hỏi đáp', 'Thời gian phản hồi TB (giờ)'],
        latestReport.frm019c.rows.map((r) => [r.teacherName, r.classCode, r.answeredThreadCount, r.avgResponseHours])
      );
    }
  });

  document.getElementById('btn-export-pdf')?.addEventListener('click', triggerPrintPdfReport);
  await renderKpi();
}

runPageInit(init);
