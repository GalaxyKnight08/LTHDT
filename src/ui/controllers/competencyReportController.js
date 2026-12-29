import { UserRole } from '../../domain/enums/LmsEnums.js';
import {
  bootstrapProtectedPage,
  clearFieldErrors,
  isTypingInForm,
  matchesRealtimeTables,
  runPageInit,
  setFieldError,
  withButtonBusy,
} from '../shared/appShell.js';
import { downloadCsvFile, triggerPrintPdfReport } from '../shared/exportUtils.js';
import {
  renderBulletRangeChartSvg,
  renderGroupedBarChartSvg,
  renderStackedDistributionSvg,
} from '../shared/svgCharts.js';
import { escapeHtml, showToast } from '../shared/toast.js';

let ctx = null;
let latestData = null;
let allAccessibleMeta = [];
let selectedClassIds = new Set();
let hasInitializedSelection = false;
let activeTab = 'overview';
let supportSkillFilter = 'ALL';
let isReminderOpen = false;

const SCOPE_LABELS = {
  ALL: 'tất cả bài đã chấm',
  HOMEWORK: 'bài tập thường xuyên',
  QUIZ_EXAM: 'đề kiểm tra / thi',
  FINAL_EXAM: 'kỳ thi cuối kỳ',
};

const SKILL_NAMES = {
  listening: 'Listening',
  speaking: 'Speaking',
  reading: 'Reading',
  writing: 'Writing',
};

const TAB_KEYS = ['overview', 'classes', 'support'];

function getVisibleClassMeta() {
  const courseId = document.getElementById('filter-course')?.value || '';
  return courseId ? allAccessibleMeta.filter((c) => c.courseId === courseId) : allAccessibleMeta;
}

function getFilteredSupportStudents() {
  if (!latestData) return [];
  if (supportSkillFilter === 'ALL') return latestData.supportStudents;
  return latestData.supportStudents.filter((st) =>
    st.weakSkills.some((w) => w.key === supportSkillFilter)
  );
}

function renderMatrixScoreCell(val, minScore) {
  if (val === null || val === undefined) {
    return `<td class="px-2.5 py-2.5 font-mono text-mono-md text-light-on-surface-variant">—</td>`;
  }
  const delta = Number((val - minScore).toFixed(1));
  const deltaStr = `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}`;
  if (val < minScore) {
    return `
      <td class="px-2.5 py-2.5 font-mono text-mono-md tabular-nums bg-light-error-container/50 text-light-on-error-container font-semibold whitespace-nowrap">
        <span class="inline-flex items-center gap-0.5"><span aria-hidden="true">↓</span>${val.toFixed(1)}</span>
        <span class="comp-matrix-cell-delta">(${deltaStr})</span>
      </td>`;
  }
  if (val >= minScore + 1) {
    return `
      <td class="px-2.5 py-2.5 font-mono text-mono-md tabular-nums bg-light-surface-container-low text-light-primary font-semibold whitespace-nowrap">
        <span class="inline-flex items-center gap-0.5"><span aria-hidden="true">↑</span>${val.toFixed(1)}</span>
        <span class="comp-matrix-cell-delta">(${deltaStr})</span>
      </td>`;
  }
  return `
    <td class="px-2.5 py-2.5 font-mono text-mono-md tabular-nums text-light-on-surface whitespace-nowrap">
      <span class="inline-flex items-center gap-0.5"><span aria-hidden="true">✓</span>${val.toFixed(1)}</span>
      <span class="comp-matrix-cell-delta">(${deltaStr})</span>
    </td>`;
}

function setActiveTab(nextTab) {
  if (!TAB_KEYS.includes(nextTab)) return;
  activeTab = nextTab;
  for (const key of TAB_KEYS) {
    const tabBtn = document.getElementById(`tab-${key}`);
    const panel = document.getElementById(`panel-${key}`);
    const isActive = key === nextTab;
    tabBtn?.setAttribute('aria-selected', String(isActive));
    panel?.classList.toggle('hidden', !isActive);
    panel?.classList.toggle('flex', isActive);
  }
}

function syncSupportSkillChips() {
  document.querySelectorAll('[data-skill-chip]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.skillChip === supportSkillFilter));
  });
}

function syncReminderDrawer({ prefill = false } = {}) {
  const form = document.getElementById('reminder-form');
  const targets = getFilteredSupportStudents();
  const toggleBtn = document.getElementById('btn-toggle-reminder');
  if (toggleBtn) toggleBtn.disabled = targets.length === 0;
  if (targets.length === 0) isReminderOpen = false;

  form?.classList.toggle('hidden', !isReminderOpen);
  const summaryEl = document.getElementById('reminder-target-summary');
  if (summaryEl) {
    const skillLabel =
      supportSkillFilter === 'ALL' ? 'kỹ năng dưới chuẩn' : SKILL_NAMES[supportSkillFilter] || 'kỹ năng yếu';
    summaryEl.textContent = `Gửi tới ${targets.length} học viên cần hỗ trợ (${skillLabel}): ${targets
      .slice(0, 5)
      .map((s) => s.studentName)
      .join(', ')}${targets.length > 5 ? ` và ${targets.length - 5} học viên khác` : ''}`;
  }

  if (prefill && isReminderOpen) {
    const titleEl = document.getElementById('reminder-title');
    const contentEl = document.getElementById('reminder-content');
    const skillLabel =
      supportSkillFilter === 'ALL' ? 'các kỹ năng dưới chuẩn' : `kỹ năng ${SKILL_NAMES[supportSkillFilter]}`;
    if (titleEl) titleEl.value = `Nhắc ôn luyện ${skillLabel}`;
    if (contentEl) {
      contentEl.value = `Thầy/cô nhận thấy điểm ${skillLabel} của em đang dưới chuẩn đầu ra khóa học. Em hãy xem lại nhận xét bài chấm và trao đổi 1–1 nếu cần hỗ trợ thêm nhé.`;
    }
    clearFieldErrors([
      [titleEl, document.getElementById('err-reminder-title')],
      [contentEl, document.getElementById('err-reminder-content')],
    ]);
  }
}

function renderClassFilterPills() {
  const visible = getVisibleClassMeta();
  const pillsHost = document.getElementById('compare-class-pills');
  const labelEl = document.getElementById('class-filter-label');
  const selectedInVisible = visible.filter((c) => selectedClassIds.has(c.classId)).length;
  if (labelEl) {
    labelEl.textContent = `Lớp học áp dụng cho toàn bộ báo cáo (${selectedInVisible} / ${visible.length} lớp đã chọn)`;
  }
  if (!pillsHost) return;

  if (visible.length === 0) {
    pillsHost.innerHTML = `<span class="font-body text-body-md text-light-on-surface-variant">Không có lớp học nào thuộc khóa đang chọn.</span>`;
    return;
  }

  pillsHost.innerHTML = visible
    .map((c) => {
      const checked = selectedClassIds.has(c.classId);
      return `
        <label class="comp-chip cursor-pointer" title="${escapeHtml(c.className)} · Chuẩn ≥ ${c.minScore} · ${c.gradedCount} bài đã chấm">
          <input type="checkbox" class="sr-only" data-cmp-class="${escapeHtml(c.classId)}" ${checked ? 'checked' : ''}>
          <span>${escapeHtml(c.classCode)}</span>
          <span class="font-mono text-[12px] opacity-90">≥${c.minScore}</span>
        </label>
      `;
    })
    .join('');

  pillsHost.querySelectorAll('[data-cmp-class]').forEach((input) => {
    input.addEventListener('change', async () => {
      const cid = input.dataset.cmpClass;
      if (input.checked) selectedClassIds.add(cid);
      else selectedClassIds.delete(cid);
      await renderCompetency();
    });
  });
}

function renderSupportTable() {
  const filtered = getFilteredSupportStudents();
  const isAdmin = ctx.currentUser.role === UserRole.ADMIN;
  document.getElementById('support-count').textContent = `${filtered.length} học viên`;
  const supportBody = document.getElementById('support-students-tbody');

  if (selectedClassIds.size === 0) {
    supportBody.innerHTML = `<tr><td colspan="5" class="p-6 text-center text-light-on-surface-variant">Hãy chọn ít nhất 1 lớp ở bộ lọc phía trên.</td></tr>`;
    syncReminderDrawer();
    return;
  }

  if (filtered.length === 0) {
    const emptyMsg =
      supportSkillFilter === 'ALL'
        ? 'Chưa ghi nhận học viên nào dưới chuẩn đầu ra trong các lớp đang chọn.'
        : `Không có học viên nào dưới chuẩn riêng ở kỹ năng ${SKILL_NAMES[supportSkillFilter]}.`;
    supportBody.innerHTML = `<tr><td colspan="5" class="p-6 text-center text-light-on-surface-variant">${escapeHtml(emptyMsg)}</td></tr>`;
    syncReminderDrawer();
    return;
  }

  supportBody.innerHTML = filtered
    .map((st) => {
      const badges = st.weakSkills
        .map((w) => {
          const gap = (w.score - st.minScore).toFixed(1);
          const highlight = supportSkillFilter === w.key ? 'border border-light-error' : '';
          return `<span class="inline-flex items-center px-2 py-0.5 rounded-sm bg-light-error-container text-light-on-error-container font-mono text-[12px] tabular-nums whitespace-nowrap ${highlight}">${escapeHtml(w.label)}: ${w.score.toFixed(1)} (${gap})</span>`;
        })
        .join(' ');
      const actionHtml = isAdmin
        ? `<a href="f1.4.5-discussions.html?resultId=${encodeURIComponent(st.latestResultId)}" class="px-3 py-1.5 rounded bg-light-surface-container-lowest border border-light-outline-variant hover:border-light-primary text-light-primary font-label text-label-sm whitespace-nowrap">Xem trao đổi</a>`
        : `<div class="flex flex-wrap gap-1.5">
             <a href="f1.4.4-grading.html" class="px-3 py-1.5 rounded bg-light-surface-container-lowest border border-light-outline-variant hover:border-light-primary text-light-on-surface font-label text-label-sm whitespace-nowrap">Xem bài chấm</a>
             <a href="f1.4.5-discussions.html?resultId=${encodeURIComponent(st.latestResultId)}" class="px-3 py-1.5 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-sm whitespace-nowrap">Nhắc nhở 1–1</a>
           </div>`;
      return `
        <tr class="hover:bg-light-surface-container-low/60">
          <td class="px-4 py-3">
            <div class="font-label text-label-lg text-light-on-surface whitespace-nowrap">${escapeHtml(st.studentName)}</div>
            <div class="font-mono text-[12px] text-light-on-surface-variant whitespace-nowrap">${escapeHtml(st.studentPhone || st.studentEmail)}</div>
          </td>
          <td class="px-3 py-3">
            <div class="font-mono text-mono-md text-light-primary whitespace-nowrap">${escapeHtml(st.classCode)} · chuẩn ≥${st.minScore}</div>
            <div class="font-body text-body-md text-light-on-surface-variant">${escapeHtml(st.assessmentTitle)}</div>
          </td>
          <td class="px-3 py-3">
            <div class="flex flex-wrap gap-1.5">${badges}</div>
          </td>
          <td class="px-3 py-3 font-mono text-mono-md tabular-nums whitespace-nowrap">${st.lessonPercent}%</td>
          <td class="px-4 py-3 print:hidden">${actionHtml}</td>
        </tr>
      `;
    })
    .join('');

  syncReminderDrawer();
}

function renderClassComparisonSection(classBreakdown) {
  document.getElementById('tab-classes-count').textContent = String(classBreakdown.length);
  document.getElementById('matrix-count').textContent = `${classBreakdown.length} lớp đang chọn`;

  const matrixBody = document.getElementById('class-matrix-tbody');
  if (classBreakdown.length === 0) {
    matrixBody.innerHTML = `<tr><td colspan="9" class="p-6 text-center text-light-on-surface-variant">Hãy chọn ít nhất 1 lớp ở bộ lọc phía trên để xem bảng so sánh.</td></tr>`;
  } else {
    matrixBody.innerHTML = classBreakdown
      .map((c) => `
        <tr data-drill-class="${escapeHtml(c.classId)}" data-drill-code="${escapeHtml(c.classCode)}" tabindex="0" class="comp-matrix-row">
          <td class="px-3 py-2.5">
            <div class="font-mono text-mono-md text-light-primary whitespace-nowrap">${escapeHtml(c.classCode)}</div>
            <div class="font-body text-body-md text-light-on-surface-variant whitespace-nowrap">GV ${escapeHtml(c.teacherName)} · chuẩn ≥${c.minScore}</div>
          </td>
          <td class="px-2.5 py-2.5 font-mono text-mono-md tabular-nums">${c.studentCount}</td>
          ${renderMatrixScoreCell(c.listeningAvg, c.minScore)}
          ${renderMatrixScoreCell(c.speakingAvg, c.minScore)}
          ${renderMatrixScoreCell(c.readingAvg, c.minScore)}
          ${renderMatrixScoreCell(c.writingAvg, c.minScore)}
          ${renderMatrixScoreCell(c.overallAvg, c.minScore)}
          <td class="px-2.5 py-2.5 font-mono text-mono-md tabular-nums">${c.avgLessonPercent}%</td>
          <td class="px-3 py-2.5 font-mono text-mono-md text-light-secondary tabular-nums whitespace-nowrap">${c.completionRatePercent}% (${c.completedCount}/${c.studentCount})</td>
        </tr>
      `)
      .join('');

    matrixBody.querySelectorAll('[data-drill-class]').forEach((row) => {
      const drill = async () => {
        const clsId = row.dataset.drillClass;
        const clsCode = row.dataset.drillCode;
        selectedClassIds = new Set([clsId]);
        setActiveTab('overview');
        await renderCompetency();
        showToast(`Đang xem riêng lớp ${clsCode}.`, 'info');
      };
      row.addEventListener('click', drill);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          drill();
        }
      });
    });
  }

  document.getElementById('class-grouped-chart').innerHTML = renderGroupedBarChartSvg(classBreakdown, {
    valueALabel: 'Tiến độ bài học',
    valueBLabel: 'Hoàn thành khóa',
  });
}

async function renderCompetency() {
  const assessmentScope = document.getElementById('filter-scope').value;
  const fullRep = await ctx.container.services.reportService.getSkillCompetencyReport(ctx.currentUser, {
    courseId: '',
    classId: '',
    assessmentScope,
  });
  allAccessibleMeta = fullRep.classBreakdown;
  const allValidIds = new Set(allAccessibleMeta.map((c) => c.classId));

  if (!hasInitializedSelection) {
    selectedClassIds = new Set(allValidIds);
    hasInitializedSelection = true;
  } else {
    selectedClassIds = new Set([...selectedClassIds].filter((id) => allValidIds.has(id)));
  }

  renderClassFilterPills();

  const rep =
    selectedClassIds.size === allAccessibleMeta.length
      ? fullRep
      : await ctx.container.services.reportService.getSkillCompetencyReport(ctx.currentUser, {
          classIds: [...selectedClassIds],
          assessmentScope,
        });
  latestData = rep;

  const h = rep.highlights;
  const mixedBadge = document.getElementById('mixed-scope-badge');
  const mixedText = document.getElementById('mixed-scope-text');
  if (mixedBadge && mixedText) {
    if (rep.scopeMeta?.isMixedScope) {
      mixedBadge.classList.remove('hidden');
      mixedText.textContent = rep.scopeMeta.hasMixedMinScore
        ? `Gộp ${rep.scopeMeta.distinctCourseCount} khóa khác chuẩn · Ưu tiên % đạt chuẩn`
        : `Đang gộp ${rep.scopeMeta.distinctCourseCount} khóa học`;
    } else {
      mixedBadge.classList.add('hidden');
    }
  }

  const fmtGap = (g) => {
    if (g === null || g === undefined) return '';
    return `${g >= 0 ? '+' : ''}${Number(g).toFixed(1)}`;
  };
  const noClassSelected = selectedClassIds.size === 0;
  document.getElementById('kpi-strongest-val').textContent = h.strongestSkill
    ? `${h.strongestSkill.label} (${h.strongestSkill.passRatePercent}%)`
    : '—';
  document.getElementById('kpi-strongest-note').textContent = noClassSelected
    ? 'Chưa chọn lớp nào'
    : !h.strongestSkill
      ? 'Chưa có bài chấm khớp lọc'
      : `TB ${h.strongestSkill.avg.toFixed(1)} · ${fmtGap(h.strongestSkill.avgGap)} so với chuẩn (${h.strongestSkill.passCount}/${h.strongestSkill.count} đạt)`;

  document.getElementById('kpi-weakest-val').textContent = h.weakestSkill
    ? `${h.weakestSkill.label} (${h.weakestSkill.passRatePercent}%)`
    : '—';
  document.getElementById('kpi-weakest-note').textContent = noClassSelected
    ? 'Chưa chọn lớp nào'
    : !h.weakestSkill
      ? 'Chưa có bài chấm khớp lọc'
      : h.weakestSkill.failCount > 0
        ? `TB ${h.weakestSkill.avg.toFixed(1)} · ${h.weakestSkill.failCount} lượt dưới chuẩn (${h.weakestSkill.passCount}/${h.weakestSkill.count} đạt)`
        : `TB ${h.weakestSkill.avg.toFixed(1)} · ${fmtGap(h.weakestSkill.avgGap)} so với chuẩn (tất cả đạt)`;

  document.getElementById('kpi-pass-val').textContent = `${h.avgPassRatePercent}%`;
  document.getElementById('kpi-pass-note').textContent = `${h.totalPassedSkillScores} / ${h.totalSkillScores} lượt đạt${
    h.minScoreReference !== null ? ` (≥ ${h.minScoreReference})` : ' theo chuẩn khóa'
  }`;

  document.getElementById('kpi-support-val').textContent = String(h.supportStudentCount);
  document.getElementById('kpi-support-note').textContent = noClassSelected
    ? 'Chưa chọn lớp nào'
    : h.supportStudentCount > 0
      ? 'Bấm để mở danh sách & nhắc nhở'
      : 'Tất cả bài chấm đều đạt chuẩn';

  const supportBadge = document.getElementById('tab-support-count');
  if (supportBadge) {
    supportBadge.textContent = String(h.supportStudentCount);
    supportBadge.classList.toggle('comp-tab-badge--alert', h.supportStudentCount > 0);
  }

  const scopeText = SCOPE_LABELS[assessmentScope] || SCOPE_LABELS.ALL;
  document.getElementById('sample-meta').textContent = `${selectedClassIds.size} lớp · ${rep.skillAverages.sampleCount} bài đã chấm (${scopeText})`;
  document.getElementById('dist-meta').textContent =
    h.minScoreReference !== null
      ? `Chuẩn đầu ra: ≥ ${h.minScoreReference} · Không tính điểm trống thành 0`
      : 'Chuẩn tính theo từng khóa học · Không tính điểm trống thành 0';

  const primaryLabel =
    selectedClassIds.size === 1 && rep.classBreakdown[0]
      ? `Lớp ${rep.classBreakdown[0].classCode}`
      : 'Điểm trung bình';
  document.getElementById('skill-bullet-chart').innerHTML = noClassSelected
    ? `<div class="p-6 text-center font-body text-body-md text-light-on-surface-variant">Hãy chọn ít nhất 1 lớp ở bộ lọc phía trên.</div>`
    : renderBulletRangeChartSvg(rep.skillStats, {
        targetScore: h.minScoreReference,
        comparison: null,
        primaryLabel,
        maxScore: 10,
      });

  document.getElementById('skill-dist-chart').innerHTML = noClassSelected
    ? `<div class="p-6 text-center font-body text-body-md text-light-on-surface-variant">Hãy chọn ít nhất 1 lớp ở bộ lọc phía trên.</div>`
    : renderStackedDistributionSvg(rep.skillStats);

  document.getElementById('skill-bands-tbody').innerHTML = rep.skillStats
    .map((s) => {
      if (!s.hasData) {
        return `
          <tr>
            <td class="px-3 py-2 font-label text-label-lg whitespace-nowrap">${escapeHtml(s.shortLabel)}</td>
            <td colspan="4" class="px-3 py-2 text-body-md text-light-on-surface-variant">Chưa có bài chấm kỹ năng này</td>
          </tr>
        `;
      }
      return `
        <tr class="hover:bg-light-surface-container-low">
          <td class="px-3 py-2 font-label text-label-lg text-light-on-surface whitespace-nowrap">${escapeHtml(s.shortLabel)}</td>
          <td class="px-2.5 py-2 font-mono text-mono-md tabular-nums ${s.bands.below5 > 0 ? 'text-light-error font-semibold' : 'text-light-on-surface-variant'}">${s.bands.below5}</td>
          <td class="px-2.5 py-2 font-mono text-mono-md tabular-nums ${s.bands.avg5_64 > 0 ? 'text-warning font-semibold' : 'text-light-on-surface-variant'}">${s.bands.avg5_64}</td>
          <td class="px-2.5 py-2 font-mono text-mono-md tabular-nums ${s.bands.good65_79 > 0 ? 'text-light-primary font-semibold' : 'text-light-on-surface-variant'}">${s.bands.good65_79}</td>
          <td class="px-3 py-2 font-mono text-mono-md tabular-nums ${s.bands.excellent8 > 0 ? 'text-light-primary font-semibold' : 'text-light-on-surface-variant'}">${s.bands.excellent8}</td>
        </tr>
      `;
    })
    .join('');

  renderClassComparisonSection(rep.classBreakdown);
  renderSupportTable();
}

async function init() {
  const compRtTables = ['assessments', 'submissions', 'assessment_results', 'enrollments'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'report-skills',
    allowedRoles: [UserRole.ADMIN, UserRole.TEACHER],
    realtimeTables: ['notifications', 'result_discussions', ...compRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, compRtTables)) return;
      if (isTypingInForm()) return;
      await renderCompetency();
    },
  });
  if (!ctx) return;

  const courses = await ctx.container.services.academicService.listCourses({}, ctx.currentUser);
  const courseSelect = document.getElementById('filter-course');
  courseSelect.innerHTML =
    `<option value="">Tất cả khóa học</option>` +
    courses.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.code)} · ${escapeHtml(c.name)}</option>`).join('');

  courseSelect.addEventListener('change', async () => {
    selectedClassIds = new Set(getVisibleClassMeta().map((c) => c.classId));
    await renderCompetency();
  });
  document.getElementById('filter-scope').addEventListener('change', renderCompetency);

  // Unified class quick-select buttons (act on currently visible pills)
  document.getElementById('btn-cmp-all')?.addEventListener('click', async () => {
    selectedClassIds = new Set(getVisibleClassMeta().map((c) => c.classId));
    await renderCompetency();
  });
  document.getElementById('btn-cmp-graded')?.addEventListener('click', async () => {
    selectedClassIds = new Set(getVisibleClassMeta().filter((c) => c.gradedCount > 0).map((c) => c.classId));
    await renderCompetency();
  });
  document.getElementById('btn-cmp-clear')?.addEventListener('click', async () => {
    selectedClassIds.clear();
    await renderCompetency();
  });

  // Tab navigation + keyboard arrow support
  document.querySelectorAll('[data-comp-tab]').forEach((btn) => {
    btn.addEventListener('click', () => setActiveTab(btn.dataset.compTab));
    btn.addEventListener('keydown', (e) => {
      const idx = TAB_KEYS.indexOf(btn.dataset.compTab);
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const next = TAB_KEYS[(idx + 1) % TAB_KEYS.length];
        setActiveTab(next);
        document.getElementById(`tab-${next}`)?.focus();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const prev = TAB_KEYS[(idx - 1 + TAB_KEYS.length) % TAB_KEYS.length];
        setActiveTab(prev);
        document.getElementById(`tab-${prev}`)?.focus();
      }
    });
  });

  // Interactive KPI shortcuts
  document.getElementById('kpi-card-strongest')?.addEventListener('click', () => setActiveTab('overview'));
  document.getElementById('kpi-card-weakest')?.addEventListener('click', () => {
    const weakKey = latestData?.highlights?.weakestSkill?.key;
    supportSkillFilter = weakKey || 'ALL';
    syncSupportSkillChips();
    renderSupportTable();
    setActiveTab('support');
  });
  document.getElementById('kpi-card-pass')?.addEventListener('click', () => setActiveTab('classes'));
  document.getElementById('kpi-card-support')?.addEventListener('click', () => {
    supportSkillFilter = 'ALL';
    syncSupportSkillChips();
    renderSupportTable();
    setActiveTab('support');
  });

  // Support skill chips
  document.querySelectorAll('[data-skill-chip]').forEach((chip) => {
    chip.addEventListener('click', () => {
      supportSkillFilter = chip.dataset.skillChip;
      syncSupportSkillChips();
      renderSupportTable();
    });
  });

  // Targeted group reminder drawer (Canvas-style close the loop)
  const reminderForm = document.getElementById('reminder-form');
  const titleEl = document.getElementById('reminder-title');
  const titleErrEl = document.getElementById('err-reminder-title');
  const contentEl = document.getElementById('reminder-content');
  const contentErrEl = document.getElementById('err-reminder-content');
  const validateText = (val, label) => {
    const trimmed = String(val ?? '').trim();
    if (!trimmed) return `${label} không được để trống.`;
    if (trimmed.length < 2) return `${label} phải có ít nhất 2 ký tự.`;
    return '';
  };

  document.getElementById('btn-toggle-reminder')?.addEventListener('click', () => {
    isReminderOpen = !isReminderOpen;
    syncReminderDrawer({ prefill: isReminderOpen });
    if (isReminderOpen) titleEl?.focus();
  });
  document.getElementById('btn-cancel-reminder')?.addEventListener('click', () => {
    isReminderOpen = false;
    syncReminderDrawer();
  });
  titleEl?.addEventListener('input', () => setFieldError(titleEl, titleErrEl, validateText(titleEl.value, 'Tiêu đề')));
  contentEl?.addEventListener('input', () => setFieldError(contentEl, contentErrEl, validateText(contentEl.value, 'Nội dung')));

  reminderForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const tMsg = validateText(titleEl.value, 'Tiêu đề');
    const cMsg = validateText(contentEl.value, 'Nội dung');
    setFieldError(titleEl, titleErrEl, tMsg);
    setFieldError(contentEl, contentErrEl, cMsg);
    if (tMsg || cMsg) {
      (tMsg ? titleEl : contentEl).focus();
      return;
    }

    const targets = getFilteredSupportStudents().map((s) => ({
      recipientId: s.studentId,
      classId: s.classId,
    }));
    const sendBtn = document.getElementById('btn-send-reminder');
    await withButtonBusy(sendBtn, 'Đang gửi...', async () => {
      try {
        const sent = await ctx.container.services.notificationService.sendTargetedReminders(ctx.currentUser, {
          targets,
          title: titleEl.value,
          content: contentEl.value,
        });
        isReminderOpen = false;
        syncReminderDrawer();
        showToast(`Đã gửi nhắc nhở tới ${sent.length} học viên.`, 'success');
      } catch (err) {
        showToast(err.message || 'Không gửi được nhắc nhở.', 'error');
      }
    });
  });

  document.getElementById('btn-export-csv')?.addEventListener('click', () => {
    if (!latestData) return;
    const rows = [
      ['PHÂN BỐ 4 KỸ NĂNG', 'Trung bình', 'Trung vị', 'Thấp nhất', 'Cao nhất', 'Cỡ mẫu', 'Số đạt chuẩn', 'Tỷ lệ đạt (%)', '< 5.0', '5.0–6.4', '6.5–7.9', '≥ 8.0'],
      ...latestData.skillStats.map((s) => [
        s.shortLabel,
        s.hasData ? s.avg : '',
        s.median ?? '',
        s.min ?? '',
        s.max ?? '',
        s.count,
        s.passCount,
        s.hasData ? s.passRatePercent : '',
        s.bands.below5,
        s.bands.avg5_64,
        s.bands.good65_79,
        s.bands.excellent8,
      ]),
      [],
      ['MA TRẬN LỚP HỌC', 'Tên lớp', 'Giảng viên', 'Sĩ số', 'Listening TB', 'Speaking TB', 'Reading TB', 'Writing TB', 'Overall TB', 'Tiến độ bài (%)', 'Hoàn thành khóa (%)', 'Chuẩn đầu ra'],
      ...latestData.classBreakdown.map((c) => [
        c.classCode,
        c.className,
        c.teacherName,
        c.studentCount,
        c.listeningAvg ?? '',
        c.speakingAvg ?? '',
        c.readingAvg ?? '',
        c.writingAvg ?? '',
        c.overallAvg ?? '',
        c.avgLessonPercent,
        c.completionRatePercent,
        c.minScore,
      ]),
      [],
      ['HỌC VIÊN CẦN HỖ TRỢ', 'Lớp', 'Bài đánh giá', 'Kỹ năng dưới chuẩn', 'Điểm thấp nhất', 'Chuẩn khóa', 'Tiến độ bài (%)'],
      ...latestData.supportStudents.map((st) => [
        st.studentName,
        st.classCode,
        st.assessmentTitle,
        st.weakSkills.map((w) => `${w.label}: ${w.score}`).join(' | '),
        st.weakestScore,
        st.minScore,
        st.lessonPercent,
      ]),
    ];
    downloadCsvFile(
      'bao-cao-nang-luc-4-ky-nang.csv',
      ['Nhóm / Mã', 'Cột 2', 'Cột 3', 'Cột 4', 'Cột 5', 'Cột 6', 'Cột 7', 'Cột 8', 'Cột 9', 'Cột 10', 'Cột 11', 'Cột 12'],
      rows
    );
  });

  document.getElementById('btn-export-pdf')?.addEventListener('click', triggerPrintPdfReport);
  await renderCompetency();
}

runPageInit(init);
