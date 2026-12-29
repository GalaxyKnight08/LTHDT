import { UserRole } from '../../domain/enums/LmsEnums.js';
import { bootstrapProtectedPage, formatDateTimeVN, matchesRealtimeTables, renderScheduleChipsHtml, runPageInit } from '../shared/appShell.js';
import { downloadCsvFile } from '../shared/exportUtils.js';
import { escapeHtml, showToast } from '../shared/toast.js';

let ctx = null;
let currentReport = null;
let activeFilter = 'ALL';

function getFilteredSortedStudents() {
  if (!currentReport) return [];
  const q = (document.getElementById('filter-student-search')?.value || '').trim().toLowerCase();
  const sortMode = document.getElementById('sort-progress')?.value || 'name';

  const filtered = currentReport.students.filter((st) => {
    if (q) {
      const hay = `${st.studentName} ${st.studentPhone || ''} ${st.studentEmail || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (activeFilter === 'LOW') return Boolean(st.needsReminder);
    if (activeFilter === 'ZERO') return st.totalLessons > 0 && st.completedCount === 0;
    if (activeFilter === 'FULL') return st.totalLessons > 0 && st.percent === 100;
    return true;
  });

  return [...filtered].sort((a, b) => {
    if (sortMode === 'risk') {
      return Number(b.needsReminder) - Number(a.needsReminder) || (a.percent ?? -1) - (b.percent ?? -1) || a.studentName.localeCompare(b.studentName, 'vi');
    }
    if (sortMode === 'asc') return (a.percent ?? -1) - (b.percent ?? -1) || a.studentName.localeCompare(b.studentName, 'vi');
    if (sortMode === 'desc') return (b.percent ?? -1) - (a.percent ?? -1) || a.studentName.localeCompare(b.studentName, 'vi');
    return a.studentName.localeCompare(b.studentName, 'vi');
  });
}

function syncFilterChips() {
  document.querySelectorAll('[data-progress-filter]').forEach((btn) => {
    const selected = btn.dataset.progressFilter === activeFilter;
    btn.setAttribute('aria-pressed', String(selected));
    btn.classList.toggle('bg-light-primary', selected);
    btn.classList.toggle('text-light-on-primary', selected);
    btn.classList.toggle('border-light-primary', selected);
    btn.classList.toggle('bg-light-surface-container-lowest', !selected);
    btn.classList.toggle('text-light-on-surface', !selected);
    btn.classList.toggle('border-light-outline-variant', !selected);
  });
}

function renderTableFromCache() {
  if (!currentReport) return;
  const report = currentReport;
  const rows = getFilteredSortedStudents();
  const hasFilter = activeFilter !== 'ALL' || Boolean((document.getElementById('filter-student-search')?.value || '').trim());

  document.getElementById('progress-table-meta').textContent = hasFilter
    ? `Hiển thị ${rows.length} / ${report.students.length} học viên`
    : `${report.students.length} học viên đang ghi danh`;

  const thead = document.getElementById('progress-thead');
  const tbody = document.getElementById('progress-tbody');

  const lessonHeaders = report.publishedLessons
    .map(
      (l) =>
        `<th title="${escapeHtml(l.title)}" class="px-gutter-md py-gutter-md text-center font-label text-label-sm text-light-on-surface-variant whitespace-nowrap cursor-default">Bài ${String(l.orderIndex).padStart(2, '0')}</th>`
    )
    .join('');

  thead.innerHTML = `
    <tr class="border-b border-light-outline-variant bg-light-surface-container-lowest">
      <th class="progress-sticky-col bg-light-surface-container-lowest px-gutter-lg py-gutter-md font-label text-label-sm text-light-on-surface-variant">Học viên</th>
      ${lessonHeaders}
      <th class="px-gutter-md py-gutter-md font-label text-label-sm text-light-on-surface-variant whitespace-nowrap">Tiến độ</th>
      <th class="px-gutter-lg py-gutter-md font-label text-label-sm text-light-on-surface-variant whitespace-nowrap">Truy cập cuối</th>
    </tr>
  `;

  if (report.students.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${report.publishedLessons.length + 3}" class="p-6 text-center text-light-on-surface-variant">Lớp chưa có học viên ghi danh.</td></tr>`;
    return;
  }

  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${report.publishedLessons.length + 3}" class="p-6 text-center text-light-on-surface-variant">Không có học viên nào khớp bộ lọc hiện tại.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map((st) => {
      const cells = st.lessonStatuses
        .map((ls) =>
          ls.isCompleted
            ? `<td class="px-gutter-md py-gutter-md text-center"><span title="Hoàn thành lúc ${escapeHtml(formatDateTimeVN(ls.completedAt))}" aria-label="Đã hoàn thành" class="inline-flex items-center justify-center rounded-full bg-light-secondary-container text-light-on-secondary-container px-1.5 py-0.5"><span class="material-symbols-outlined text-[16px]" aria-hidden="true">check</span></span></td>`
            : `<td class="px-gutter-md py-gutter-md text-center"><span title="Chưa hoàn thành" aria-label="Chưa hoàn thành" class="font-mono text-mono-md text-light-on-surface-variant">—</span></td>`
        )
        .join('');

      const progressCell =
        st.percent === null
          ? `<span class="font-mono text-mono-md text-light-on-surface-variant">—</span>`
          : (() => {
              const fillModifier =
                st.paceStatus === 'COMPLETED'
                  ? 'progress-mini-fill--complete'
                  : st.paceStatus === 'NEEDS_REMINDER'
                    ? 'progress-mini-fill--low'
                    : '';
              const textColor =
                st.paceStatus === 'COMPLETED'
                  ? 'text-light-primary'
                  : st.paceStatus === 'NEEDS_REMINDER'
                    ? 'text-light-error'
                    : 'text-light-on-surface';
              const statusNoteHtml =
                st.paceStatus === 'NEEDS_REMINDER'
                  ? `<div class="flex flex-wrap gap-1 mt-1">${st.warningReasons
                      .map((r) => `<span class="px-1.5 py-0.5 rounded-sm bg-light-error-container text-light-on-error-container font-label text-[12px] whitespace-nowrap">${escapeHtml(r)}</span>`)
                      .join('')}</div>`
                  : st.paceStatus === 'ON_TRACK'
                    ? `<span class="font-label text-[12px] text-light-primary whitespace-nowrap">Đúng nhịp</span>`
                    : st.paceStatus === 'NOT_STARTED'
                      ? `<span class="font-label text-[12px] text-light-on-surface-variant whitespace-nowrap">Chưa khai giảng</span>`
                      : `<span class="font-label text-[12px] text-light-primary whitespace-nowrap">Hoàn thành</span>`;
              return `
                <div class="flex flex-col">
                  <div class="flex items-center gap-2 whitespace-nowrap">
                    <div class="progress-mini-track" aria-hidden="true">
                      <div class="progress-mini-fill ${fillModifier}" style="width: ${st.percent}%"></div>
                    </div>
                    <span class="font-mono text-mono-md tabular-nums ${textColor}">${st.percent}%</span>
                  </div>
                  ${statusNoteHtml}
                </div>
              `;
            })();

      return `
        <tr class="hover:bg-light-surface-container-low">
          <td class="progress-sticky-col bg-light-surface-container-lowest px-gutter-lg py-gutter-md">
            <div class="font-label text-label-lg text-light-on-surface truncate">${escapeHtml(st.studentName)}</div>
            <div class="font-mono text-[12px] text-light-on-surface-variant truncate">${escapeHtml(st.studentPhone || st.studentEmail)}</div>
          </td>
          ${cells}
          <td class="px-gutter-md py-gutter-md">${progressCell}</td>
          <td class="px-gutter-lg py-gutter-md font-mono text-mono-md text-light-on-surface-variant tabular-nums whitespace-nowrap">${st.lastAccessedAt ? formatDateTimeVN(st.lastAccessedAt) : '—'}</td>
        </tr>
      `;
    })
    .join('');
}

async function renderReport(classId) {
  if (!classId) return;
  currentReport = await ctx.container.services.learningService.getClassProgressReport(ctx.currentUser, classId);
  const { metrics } = currentReport;

  document.getElementById('metric-avg').textContent = metrics.avgPercent === null ? '—' : `${metrics.avgPercent}%`;
  document.getElementById('metric-lessons-note').textContent =
    metrics.totalPublishedLessons === 0
      ? 'Chưa có bài học nào được xuất bản'
      : `Tính trên ${metrics.totalPublishedLessons} bài học đã xuất bản`;
  document.getElementById('metric-full').textContent =
    metrics.totalPublishedLessons === 0 ? '—' : `${metrics.fullCompletedCount} / ${metrics.totalStudents}`;
  document.getElementById('metric-low').textContent = String(metrics.needsReminderCount);
  const paceNoteEl = document.getElementById('metric-pace-note');
  if (paceNoteEl) {
    if (metrics.totalPublishedLessons === 0) {
      paceNoteEl.textContent = 'Chưa có bài học nào được xuất bản';
    } else if (metrics.classPhase === 'NOT_STARTED') {
      paceNoteEl.textContent = 'Lớp chưa khai giảng — chưa áp dụng cảnh báo';
    } else if (metrics.expectedPercent !== null) {
      paceNoteEl.textContent = `Kỳ vọng hôm nay: ~${metrics.expectedPercent}% · chậm >${metrics.paceTolerancePercent}% hoặc ngưng ≥${metrics.inactiveWarningDays} ngày`;
    } else {
      paceNoteEl.textContent = `Ngưng học ≥${metrics.inactiveWarningDays} ngày khi chưa hoàn thành`;
    }
  }

  syncFilterChips();
  renderTableFromCache();
}

function handleExportCsv() {
  if (!currentReport) return;
  const rows = getFilteredSortedStudents();
  if (rows.length === 0) {
    showToast('Không có dữ liệu học viên để xuất CSV.', 'warning');
    return;
  }
  const headers = [
    'STT',
    'Học viên',
    'Số điện thoại',
    'Email',
    ...currentReport.publishedLessons.map((l) => `Bài ${String(l.orderIndex).padStart(2, '0')} - ${l.title}`),
    'Hoàn thành',
    'Tổng bài xuất bản',
    'Tỷ lệ (%)',
    'Đánh giá nhịp độ',
    'Lý do nhắc nhở',
    'Số ngày chưa học',
    'Truy cập cuối',
  ];
  const paceLabels = {
    NO_LESSONS: 'Chưa có bài xuất bản',
    NOT_STARTED: 'Chưa khai giảng',
    COMPLETED: 'Hoàn thành',
    ON_TRACK: 'Đúng nhịp',
    NEEDS_REMINDER: 'Cần nhắc',
  };
  const dataRows = rows.map((st, idx) => [
    idx + 1,
    st.studentName,
    st.studentPhone || '',
    st.studentEmail || '',
    ...st.lessonStatuses.map((ls) => (ls.isCompleted ? `Xong (${formatDateTimeVN(ls.completedAt)})` : 'Chưa xong')),
    st.completedCount,
    st.totalLessons,
    st.percent === null ? '' : st.percent,
    paceLabels[st.paceStatus] || '',
    (st.warningReasons || []).join('; '),
    st.daysInactive,
    st.lastAccessedAt ? formatDateTimeVN(st.lastAccessedAt) : '',
  ]);
  const code = String(currentReport.classInfo?.classCode || 'lop').replace(/[^a-zA-Z0-9_-]+/g, '_');
  downloadCsvFile(`tien-do-${code}.csv`, headers, dataRows);
  showToast('Đã xuất báo cáo tiến độ CSV.', 'success');
}

async function init() {
  const progressRtTables = ['lessons', 'lesson_progress', 'enrollments'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'class-progress',
    allowedRoles: [UserRole.ADMIN, UserRole.TEACHER],
    realtimeTables: ['notifications', 'result_discussions', ...progressRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, progressRtTables)) return;
      const curClassId = document.getElementById('select-class')?.value;
      if (curClassId) await renderReport(curClassId);
    },
  });
  if (!ctx) return;

  const classes = await ctx.container.services.academicService.listClasses(ctx.currentUser);
  const select = document.getElementById('select-class');
  if (classes.length === 0) {
    select.innerHTML = `<option value="">Chưa có lớp học nào</option>`;
    return;
  }
  select.innerHTML = classes
    .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.classCode)} · ${escapeHtml(c.className)} (${c.studentCount} HV)</option>`)
    .join('');
  const schedHost = document.getElementById('select-class-schedule');
  const syncClassScheduleChips = () => {
    const activeCls = classes.find((c) => c.id === select.value);
    if (schedHost) schedHost.innerHTML = renderScheduleChipsHtml(activeCls?.schedule);
  };
  syncClassScheduleChips();

  select.addEventListener('change', () => {
    syncClassScheduleChips();
    renderReport(select.value);
  });
  document.getElementById('filter-student-search')?.addEventListener('input', renderTableFromCache);
  document.getElementById('sort-progress')?.addEventListener('change', renderTableFromCache);
  document.getElementById('btn-export-csv')?.addEventListener('click', handleExportCsv);
  document.querySelectorAll('[data-progress-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeFilter = btn.dataset.progressFilter || 'ALL';
      syncFilterChips();
      renderTableFromCache();
    });
  });

  await renderReport(classes[0].id);
}

runPageInit(init);
