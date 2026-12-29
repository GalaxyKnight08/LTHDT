import { CourseStatus, UserRole } from '../../domain/enums/LmsEnums.js';
import {
  bootstrapProtectedPage,
  clearFieldErrors,
  formatDateVN,
  formatStatusLabel,
  matchesRealtimeTables,
  runPageInit,
  setFieldError,
  withButtonBusy,
} from '../shared/appShell.js';
import { escapeHtml, showToast } from '../shared/toast.js';

function getCourseErrorPairs() {
  return [
    [document.getElementById('course-code'), document.getElementById('err-course-code')],
    [document.getElementById('course-min-score'), document.getElementById('err-course-min-score')],
    [document.getElementById('course-name'), document.getElementById('err-course-name')],
    [document.getElementById('course-standard'), document.getElementById('err-course-standard')],
  ];
}

function validateCourseCode(val) {
  if (!isCreateMode) return '';
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return 'Mã khóa học không được để trống.';
  if (!/^[A-Z0-9_-]{3,24}$/i.test(trimmed)) return 'Mã khóa học phải từ 3–24 ký tự (chữ, số, gạch ngang, gạch dưới).';
  return '';
}

function validateCourseMinScore(val) {
  const raw = String(val ?? '').trim();
  if (!raw) return 'Điểm đạt tối thiểu không được để trống.';
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 10) return 'Điểm đạt tối thiểu phải nằm trong khoảng 0.0 – 10.0.';
  return '';
}

function validateCourseName(val) {
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return 'Tên khóa học không được để trống.';
  if (trimmed.length < 3) return 'Tên khóa học phải có ít nhất 3 ký tự.';
  return '';
}

function validateCourseStandard(val) {
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return 'Chuẩn đầu ra không được để trống.';
  if (trimmed.length < 2) return 'Chuẩn đầu ra phải có ít nhất 2 ký tự.';
  return '';
}

let ctx = null;
let selectedCourseId = null;
let isCreateMode = false;
let isEditMode = false;

async function renderCourses() {
  const search = document.getElementById('filter-search').value;
  const status = document.getElementById('filter-status').value;
  const courses = await ctx.container.services.academicService.listCourses({ search, status }, ctx.currentUser);

  const listHost = document.getElementById('courses-list');
  document.getElementById('courses-count').textContent = `${courses.length} khóa học`;

  if (courses.length === 0) {
    listHost.innerHTML = `<div class="p-6 text-center text-light-on-surface-variant">Không có khóa học phù hợp.</div>`;
    return;
  }

  if (!isCreateMode && (!selectedCourseId || !courses.some((c) => c.id === selectedCourseId))) {
    selectedCourseId = courses[0].id;
  }

  listHost.innerHTML = courses
    .map((c) => {
      const selected = !isCreateMode && c.id === selectedCourseId;
      const badge =
        c.status === CourseStatus.OPEN
          ? `<span class="px-2 py-0.5 rounded-sm bg-light-surface-container-low text-light-primary border border-light-outline-variant font-label text-label-sm whitespace-nowrap shrink-0">${escapeHtml(formatStatusLabel(c.status))}</span>`
          : `<span class="px-2 py-0.5 rounded-sm bg-light-secondary-container text-light-on-secondary-container font-label text-label-sm whitespace-nowrap shrink-0">${escapeHtml(formatStatusLabel(c.status))}</span>`;
      return `
        <button type="button" data-course-id="${escapeHtml(c.id)}" class="w-full text-left p-gutter-md border-b border-light-outline-variant flex items-center justify-between gap-gutter-sm ${
        selected ? 'bg-light-surface-container-low border-l-4 border-l-light-primary' : 'bg-light-surface-container-lowest hover:bg-light-surface-container-low'
      }">
          <div class="min-w-0">
            <div class="font-mono text-[12px] text-light-primary">${escapeHtml(c.code)}</div>
            <div class="font-label text-label-lg text-light-on-surface truncate">${escapeHtml(c.name)}</div>
            <div class="font-body text-body-md text-light-on-surface-variant truncate">${escapeHtml(c.outputStandard)} · Đạt ≥ ${c.minScore.toFixed(1)}</div>
          </div>
          ${badge}
        </button>
      `;
    })
    .join('');

  listHost.querySelectorAll('button[data-course-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      isCreateMode = false;
      isEditMode = false;
      selectedCourseId = btn.dataset.courseId;
      renderCourses();
    });
  });

  if (!isCreateMode) await renderDetail(courses);
}

async function renderDetail(prefetchedCourses = null) {
  const isAdmin = ctx.currentUser.role === UserRole.ADMIN;
  const codeEl = document.getElementById('course-code');
  const nameEl = document.getElementById('course-name');
  const stdEl = document.getElementById('course-standard');
  const minEl = document.getElementById('course-min-score');
  const descEl = document.getElementById('course-desc');
  const archiveBtn = document.getElementById('btn-toggle-archive');
  const editBtn = document.getElementById('btn-edit-course');
  const cancelBtn = document.getElementById('btn-cancel-edit');
  const saveBtn = document.getElementById('btn-save-course');
  const metaEl = document.getElementById('course-meta');
  clearFieldErrors(getCourseErrorPairs());

  if (isCreateMode) {
    document.getElementById('detail-title').textContent = 'Tạo khóa học mới';
    codeEl.value = '';
    codeEl.disabled = !isAdmin;
    nameEl.value = '';
    stdEl.value = '';
    minEl.value = '6.5';
    descEl.value = '';
    [nameEl, stdEl, minEl, descEl].forEach((el) => {
      el.disabled = !isAdmin;
    });
    editBtn?.classList.add('hidden');
    archiveBtn?.classList.add('hidden');
    cancelBtn?.classList.toggle('hidden', !isAdmin);
    saveBtn.classList.toggle('hidden', !isAdmin);
    saveBtn.disabled = false;
    saveBtn.textContent = 'Tạo khóa học';
    metaEl.textContent = 'Thiết lập khóa học và chuẩn đầu ra mới.';
    return;
  }

  const cachedCourse = prefetchedCourses?.find((c) => c.id === selectedCourseId);
  const c = cachedCourse ?? (await ctx.container.repos.courses.findById(selectedCourseId))?.toDTO();
  if (!c) return;
  const isArchived = c.status === CourseStatus.ARCHIVED;
  const editingNow = isAdmin && isEditMode && !isArchived;

  document.getElementById('detail-title').textContent = `${c.code} — ${c.name}`;
  codeEl.value = c.code;
  codeEl.disabled = true;
  nameEl.value = c.name;
  stdEl.value = c.outputStandard;
  minEl.value = c.minScore.toFixed(1);
  descEl.value = c.description || '';
  metaEl.textContent = `Ngày tạo: ${formatDateVN(c.createdAt)} · Trạng thái: ${formatStatusLabel(c.status)}`;

  [nameEl, stdEl, minEl, descEl].forEach((el) => {
    el.disabled = !editingNow;
  });

  editBtn?.classList.toggle('hidden', !isAdmin || isArchived || editingNow);
  cancelBtn?.classList.toggle('hidden', !editingNow);
  saveBtn.classList.toggle('hidden', !editingNow);
  saveBtn.disabled = false;
  saveBtn.textContent = 'Lưu thay đổi';

  archiveBtn.classList.toggle('hidden', !isAdmin || editingNow);
  archiveBtn.disabled = false;
  archiveBtn.textContent = isArchived ? 'Mở lại khóa học' : 'Lưu trữ';
  archiveBtn.title = isArchived
    ? 'Mở lại khóa học để tiếp tục tuyển sinh và chỉnh sửa'
    : 'Chuyển khóa học sang trạng thái Đã lưu trữ (ngừng tuyển sinh)';
}

async function init() {
  const courseRtTables = ['courses', 'classes', 'enrollments'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'courses',
    realtimeTables: ['notifications', 'result_discussions', ...courseRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, courseRtTables)) return;
      if (isCreateMode || isEditMode) return;
      await renderCourses();
    },
  });
  if (!ctx) return;

  const isAdmin = ctx.currentUser.role === UserRole.ADMIN;
  document.getElementById('btn-new-course')?.classList.toggle('hidden', !isAdmin);
  if (!isAdmin) {
    document.title = 'F1.2.1 — Các khóa học đã tham gia | LexisEdu LMS';
    const eyebrowEl = document.getElementById('courses-page-eyebrow');
    const headingEl = document.getElementById('courses-page-heading');
    if (eyebrowEl) eyebrowEl.textContent = 'F1.2.1 · CÁC KHÓA HỌC ĐÃ THAM GIA';
    if (headingEl) headingEl.textContent = 'Các khóa học đã tham gia';
  }

  document.getElementById('filter-search')?.addEventListener('input', renderCourses);
  document.getElementById('filter-status')?.addEventListener('change', renderCourses);
  document.getElementById('btn-clear-filter')?.addEventListener('click', () => {
    document.getElementById('filter-search').value = '';
    document.getElementById('filter-status').value = '';
    renderCourses();
  });

  document.getElementById('btn-new-course')?.addEventListener('click', () => {
    isCreateMode = true;
    isEditMode = false;
    renderCourses();
    renderDetail();
  });

  document.getElementById('btn-edit-course')?.addEventListener('click', async () => {
    if (!isAdmin || isCreateMode) return;
    isEditMode = true;
    await renderDetail();
    document.getElementById('course-name')?.focus();
  });

  document.getElementById('btn-cancel-edit')?.addEventListener('click', () => {
    isCreateMode = false;
    isEditMode = false;
    renderCourses();
    renderDetail();
  });

  const codeEl = document.getElementById('course-code');
  const codeErrEl = document.getElementById('err-course-code');
  const minEl = document.getElementById('course-min-score');
  const minErrEl = document.getElementById('err-course-min-score');
  const nameEl = document.getElementById('course-name');
  const nameErrEl = document.getElementById('err-course-name');
  const stdEl = document.getElementById('course-standard');
  const stdErrEl = document.getElementById('err-course-standard');

  codeEl?.addEventListener('input', () => {
    if (isCreateMode) setFieldError(codeEl, codeErrEl, validateCourseCode(codeEl.value));
  });
  minEl?.addEventListener('input', () => {
    if (isCreateMode || isEditMode) setFieldError(minEl, minErrEl, validateCourseMinScore(minEl.value));
  });
  nameEl?.addEventListener('input', () => {
    if (isCreateMode || isEditMode) setFieldError(nameEl, nameErrEl, validateCourseName(nameEl.value));
  });
  stdEl?.addEventListener('input', () => {
    if (isCreateMode || isEditMode) setFieldError(stdEl, stdErrEl, validateCourseStandard(stdEl.value));
  });

  const courseForm = document.getElementById('course-form');
  courseForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isAdmin || (!isCreateMode && !isEditMode)) return;
    const codeMsg = validateCourseCode(codeEl.value);
    const minMsg = validateCourseMinScore(minEl.value);
    const nameMsg = validateCourseName(nameEl.value);
    const stdMsg = validateCourseStandard(stdEl.value);
    setFieldError(codeEl, codeErrEl, codeMsg);
    setFieldError(minEl, minErrEl, minMsg);
    setFieldError(nameEl, nameErrEl, nameMsg);
    setFieldError(stdEl, stdErrEl, stdMsg);
    if (codeMsg || minMsg || nameMsg || stdMsg) {
      (codeMsg ? codeEl : minMsg ? minEl : nameMsg ? nameEl : stdEl).focus();
      return;
    }

    const submitBtn = document.getElementById('btn-save-course');
    await withButtonBusy(submitBtn, 'Đang lưu...', async () => {
      try {
        const payload = {
          code: codeEl.value,
          name: nameEl.value,
          outputStandard: stdEl.value,
          minScore: minEl.value,
          description: document.getElementById('course-desc').value,
        };
        if (isCreateMode) {
          const created = await ctx.container.services.academicService.createCourse(ctx.currentUser, payload);
          isCreateMode = false;
          isEditMode = false;
          selectedCourseId = created.id;
          showToast(`Đã tạo khóa học ${created.code}.`, 'success');
        } else {
          const updated = await ctx.container.services.academicService.updateCourse(ctx.currentUser, selectedCourseId, payload);
          isEditMode = false;
          showToast(`Đã cập nhật khóa học ${updated.code}.`, 'success');
        }
        clearFieldErrors(getCourseErrorPairs());
        await renderCourses();
      } catch (err) {
        const msg = err.message || 'Không lưu được khóa học.';
        if (/mã khóa học|tồn tại/i.test(msg)) {
          setFieldError(codeEl, codeErrEl, msg);
          codeEl.focus();
        } else if (/điểm đạt|min_score/i.test(msg)) {
          setFieldError(minEl, minErrEl, msg);
          minEl.focus();
        } else if (/tên khóa học/i.test(msg)) {
          setFieldError(nameEl, nameErrEl, msg);
          nameEl.focus();
        } else if (/chuẩn đầu ra/i.test(msg)) {
          setFieldError(stdEl, stdErrEl, msg);
          stdEl.focus();
        } else {
          showToast(msg, 'error');
        }
      }
    });
  });

  const archiveToggleBtn = document.getElementById('btn-toggle-archive');
  archiveToggleBtn?.addEventListener('click', async () => {
    await withButtonBusy(archiveToggleBtn, 'Đang xử lý...', async () => {
      try {
        const updated = await ctx.container.services.academicService.toggleCourseArchive(ctx.currentUser, selectedCourseId);
        isEditMode = false;
        showToast(
          updated.status === CourseStatus.ARCHIVED
            ? `Đã chuyển khóa ${updated.code} sang Đã lưu trữ.`
            : `Đã mở lại khóa ${updated.code}.`,
          'warning'
        );
        await renderCourses();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  await renderCourses();
}

runPageInit(init);
