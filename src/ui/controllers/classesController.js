import { ClassStatus, CourseStatus, UserRole } from '../../domain/enums/LmsEnums.js';
import {
  WEEKDAY_ORDER,
  addDaysIso,
  bootstrapProtectedPage,
  clearFieldErrors,
  formatDateVN,
  formatDayLabel,
  formatSchedule,
  formatStatusLabel,
  matchesRealtimeTables,
  parseSchedule,
  renderScheduleChipsHtml,
  runPageInit,
  setFieldError,
  withButtonBusy,
} from '../shared/appShell.js';
import { escapeHtml, showToast } from '../shared/toast.js';

function getClassErrorPairs() {
  return [
    [document.getElementById('class-course'), document.getElementById('err-class-course')],
    [document.getElementById('class-teacher'), document.getElementById('err-class-teacher')],
    [document.getElementById('class-code'), document.getElementById('err-class-code')],
    [document.getElementById('class-name'), document.getElementById('err-class-name')],
    [document.getElementById('class-start'), document.getElementById('err-class-start')],
    [document.getElementById('class-end'), document.getElementById('err-class-end')],
    [null, document.getElementById('err-class-schedule')],
  ];
}

function getScheduleDayCheckboxes() {
  return Array.from(document.querySelectorAll('[data-schedule-day]'));
}

function getOrderedScheduleSlots() {
  return WEEKDAY_ORDER.filter((d) => activeScheduleSlots.has(d)).map((d) => ({
    day: d,
    ...activeScheduleSlots.get(d),
  }));
}

function syncScheduleDayPillStyles(disabled) {
  getScheduleDayCheckboxes().forEach((cb) => {
    cb.checked = activeScheduleSlots.has(cb.value);
    cb.disabled = disabled;
    const pill = cb.closest('[data-day-pill]');
    if (!pill) return;
    pill.classList.toggle('bg-light-primary', cb.checked);
    pill.classList.toggle('text-light-on-primary', cb.checked);
    pill.classList.toggle('border-light-primary', cb.checked);
    pill.classList.toggle('bg-light-surface-container-lowest', !cb.checked);
    pill.classList.toggle('text-light-on-surface', !cb.checked);
    pill.classList.toggle('border-light-outline-variant', !cb.checked);
    pill.classList.toggle('opacity-60', disabled && !cb.checked);
    pill.classList.toggle('cursor-not-allowed', disabled);
    pill.classList.toggle('cursor-pointer', !disabled);
  });
}

function validateScheduleSlots(slots) {
  const perDayErrors = new Map();
  let firstErrorMsg = '';
  let firstErrorDay = null;
  for (const s of slots) {
    let msg = '';
    if (!s.startTime || !s.endTime) {
      msg = `${formatDayLabel(s.day)}: vui lòng chọn đủ giờ bắt đầu và giờ kết thúc.`;
    } else if (s.startTime >= s.endTime) {
      msg = `${formatDayLabel(s.day)}: giờ kết thúc phải sau giờ bắt đầu.`;
    }
    if (msg) {
      perDayErrors.set(s.day, msg);
      if (!firstErrorMsg) {
        firstErrorMsg = msg;
        firstErrorDay = s.day;
      }
    }
  }
  return { perDayErrors, firstErrorMsg, firstErrorDay };
}

function updateScheduleValidationUi(showErrors = true) {
  const slots = getOrderedScheduleSlots();
  const { perDayErrors, firstErrorMsg, firstErrorDay } = validateScheduleSlots(slots);
  const errEl = document.getElementById('err-class-schedule');
  setFieldError(null, errEl, showErrors ? firstErrorMsg : '');
  document.querySelectorAll('[data-slot-end]').forEach((inputEl) => {
    const hasErr = showErrors && perDayErrors.has(inputEl.dataset.slotEnd);
    inputEl.classList.toggle('border-light-error', hasErr);
    inputEl.classList.toggle('border-light-outline-variant', !hasErr);
    inputEl.setAttribute('aria-invalid', String(hasErr));
  });
  document.querySelectorAll('[data-slot-start]').forEach((inputEl) => {
    const day = inputEl.dataset.slotStart;
    const slot = activeScheduleSlots.get(day);
    const missingStart = showErrors && perDayErrors.has(day) && (!slot?.startTime);
    inputEl.classList.toggle('border-light-error', missingStart);
    inputEl.classList.toggle('border-light-outline-variant', !missingStart);
    inputEl.setAttribute('aria-invalid', String(missingStart));
  });
  return { perDayErrors, firstErrorMsg, firstErrorDay };
}

function renderScheduleSlots(disabled) {
  const host = document.getElementById('schedule-slots');
  const commonBtn = document.getElementById('btn-apply-common-time');
  const slots = getOrderedScheduleSlots();
  syncScheduleDayPillStyles(disabled);

  if (commonBtn) {
    commonBtn.classList.toggle('hidden', disabled || slots.length < 2);
  }
  if (!host) return;

  if (slots.length === 0) {
    host.innerHTML = activeLegacySchedule
      ? `<div class="rounded bg-light-surface-container-low border border-light-outline-variant px-3 py-2 font-body text-body-md text-light-on-surface-variant">Lịch cũ: <span class="font-mono text-light-on-surface">${escapeHtml(activeLegacySchedule)}</span></div>`
      : '';
    updateScheduleValidationUi(false);
    return;
  }

  host.innerHTML = slots
    .map(
      (s) => `
      <div class="rounded bg-light-surface-container-low border border-light-outline-variant px-3 py-2 grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
        <span class="sm:col-span-3 font-label text-label-sm text-light-on-surface">${escapeHtml(formatDayLabel(s.day))}</span>
        <div class="sm:col-span-9 flex items-center gap-2">
          <input type="time" data-slot-start="${escapeHtml(s.day)}" value="${escapeHtml(s.startTime)}" ${disabled ? 'disabled' : ''} aria-label="Giờ bắt đầu ${escapeHtml(formatDayLabel(s.day))}" class="flex-1 min-w-0 rounded bg-light-surface-container-lowest border border-light-outline-variant px-2.5 py-1.5 font-mono text-mono-md disabled:bg-light-surface-container-low">
          <span class="text-light-on-surface-variant font-label text-label-sm shrink-0">→</span>
          <input type="time" data-slot-end="${escapeHtml(s.day)}" value="${escapeHtml(s.endTime)}" ${disabled ? 'disabled' : ''} aria-label="Giờ kết thúc ${escapeHtml(formatDayLabel(s.day))}" class="flex-1 min-w-0 rounded bg-light-surface-container-lowest border border-light-outline-variant px-2.5 py-1.5 font-mono text-mono-md disabled:bg-light-surface-container-low">
        </div>
      </div>`
    )
    .join('');

  host.querySelectorAll('[data-slot-start]').forEach((inputEl) => {
    const onTimeChange = () => {
      const day = inputEl.dataset.slotStart;
      const cur = activeScheduleSlots.get(day);
      if (!cur) return;
      cur.startTime = inputEl.value;
      activeLegacySchedule = '';
      updateScheduleValidationUi(true);
    };
    inputEl.addEventListener('input', onTimeChange);
    inputEl.addEventListener('change', onTimeChange);
  });

  host.querySelectorAll('[data-slot-end]').forEach((inputEl) => {
    const onTimeChange = () => {
      const day = inputEl.dataset.slotEnd;
      const cur = activeScheduleSlots.get(day);
      if (!cur) return;
      cur.endTime = inputEl.value;
      activeLegacySchedule = '';
      updateScheduleValidationUi(true);
    };
    inputEl.addEventListener('input', onTimeChange);
    inputEl.addEventListener('change', onTimeChange);
  });

  updateScheduleValidationUi(false);
}

function setScheduleInputs(rawSchedule, disabled) {
  const parsed = parseSchedule(rawSchedule);
  activeScheduleSlots = new Map();
  parsed.slots.forEach((s) => {
    activeScheduleSlots.set(s.day, { startTime: s.startTime, endTime: s.endTime });
  });
  activeLegacySchedule = parsed.slots.length === 0 ? parsed.raw : '';
  renderScheduleSlots(disabled);
  return activeLegacySchedule;
}

function validateClassCourse(val) {
  if (!isCreateMode) return '';
  return val ? '' : 'Vui lòng chọn khóa học gốc.';
}

function validateClassTeacher(val) {
  return val ? '' : 'Vui lòng chọn giảng viên phụ trách.';
}

function validateClassCode(val) {
  if (!isCreateMode) return '';
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return 'Mã lớp không được để trống.';
  if (trimmed.length < 3) return 'Mã lớp không được nhỏ hơn 3 ký tự.';
  return '';
}

function validateClassName(val) {
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return 'Tên lớp học không được để trống.';
  if (trimmed.length < 3) return 'Tên lớp không được nhỏ hơn 3 ký tự.';
  return '';
}

function validateClassDates(startVal, endVal) {
  const startMsg = startVal ? '' : 'Ngày khai giảng không được để trống.';
  let endMsg = endVal ? '' : 'Ngày kết thúc không được để trống.';
  if (!startMsg && !endMsg && Date.parse(startVal) > Date.parse(endVal)) {
    endMsg = 'Ngày khai giảng phải trước hoặc bằng ngày kết thúc.';
  }
  return { startMsg, endMsg };
}

let ctx = null;
let selectedClassId = null;
let isCreateMode = false;
let isEditMode = false;
let activeScheduleSlots = new Map();
let activeLegacySchedule = '';

async function populateDropdowns() {
  const courses = await ctx.container.services.academicService.listCourses({}, ctx.currentUser);
  const filterCourse = document.getElementById('filter-course');
  const formCourse = document.getElementById('class-course');

  filterCourse.innerHTML = `<option value="">Tất cả khóa học</option>` +
    courses.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.code)} — ${escapeHtml(c.name)}</option>`).join('');

  formCourse.innerHTML = courses
    .filter((c) => c.status === CourseStatus.OPEN)
    .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.code)} — ${escapeHtml(c.name)}</option>`)
    .join('');

  const teachers = await ctx.container.services.academicService.listTeachers();
  document.getElementById('class-teacher').innerHTML = teachers
    .map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.fullName)} (${escapeHtml(t.phone || t.email)})</option>`)
    .join('');
}

async function renderClasses() {
  const search = document.getElementById('filter-search').value;
  const courseId = document.getElementById('filter-course').value;
  const status = document.getElementById('filter-status').value;

  const classes = await ctx.container.services.academicService.listClasses(ctx.currentUser, { search, courseId, status });
  const listHost = document.getElementById('classes-list');
  document.getElementById('classes-count').textContent = `${classes.length} lớp học`;

  if (classes.length === 0) {
    listHost.innerHTML = `<div class="p-6 text-center text-light-on-surface-variant">Không tìm thấy lớp học phù hợp.</div>`;
    return;
  }

  if (!isCreateMode && (!selectedClassId || !classes.some((c) => c.id === selectedClassId))) {
    selectedClassId = classes[0].id;
  }

  listHost.innerHTML = classes
    .map((cls) => {
      const selected = !isCreateMode && cls.id === selectedClassId;
      const badgeCls =
        cls.status === ClassStatus.ACTIVE
          ? 'bg-light-surface-container-low text-light-primary border border-light-outline-variant'
          : cls.status === ClassStatus.UPCOMING
            ? 'bg-light-secondary-container text-light-on-secondary-container'
            : 'bg-light-error-container text-light-on-error-container';
      return `
        <button type="button" data-class-id="${escapeHtml(cls.id)}" class="w-full text-left p-gutter-md border-b border-light-outline-variant flex items-center justify-between gap-gutter-sm ${
        selected ? 'bg-light-surface-container-low border-l-4 border-l-light-primary' : 'bg-light-surface-container-lowest hover:bg-light-surface-container-low'
      }">
          <div class="min-w-0">
            <div class="font-mono text-[12px] text-light-primary">${escapeHtml(cls.classCode)} · ${escapeHtml(cls.courseCode)}</div>
            <div class="font-label text-label-lg text-light-on-surface truncate">${escapeHtml(cls.className)}</div>
            <div class="font-body text-body-md text-light-on-surface-variant truncate">GV: ${escapeHtml(cls.teacherName)} · ${cls.studentCount} HV</div>
            ${renderScheduleChipsHtml(cls.schedule)}
          </div>
          <span class="px-2 py-0.5 rounded-sm font-label text-label-sm whitespace-nowrap shrink-0 ${badgeCls}">${escapeHtml(formatStatusLabel(cls.status))}</span>
        </button>
      `;
    })
    .join('');

  listHost.querySelectorAll('button[data-class-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      isCreateMode = false;
      isEditMode = false;
      selectedClassId = btn.dataset.classId;
      renderClasses();
    });
  });

  if (!isCreateMode) await renderDetail(classes);
}

async function renderDetail(prefetchedClasses = null) {
  const isAdmin = ctx.currentUser.role === UserRole.ADMIN;
  const courseSelect = document.getElementById('class-course');
  const teacherSelect = document.getElementById('class-teacher');
  const codeInput = document.getElementById('class-code');
  const nameInput = document.getElementById('class-name');
  const startInput = document.getElementById('class-start');
  const endInput = document.getElementById('class-end');
  const saveBtn = document.getElementById('btn-save-class');
  const editBtn = document.getElementById('btn-edit-class');
  const cancelBtn = document.getElementById('btn-cancel-class');
  const closeBtn = document.getElementById('btn-toggle-close');
  const metaEl = document.getElementById('class-meta');
  clearFieldErrors(getClassErrorPairs());

  if (isCreateMode) {
    document.getElementById('detail-title').textContent = 'Mở lớp học mới';
    courseSelect.disabled = !isAdmin;
    codeInput.value = '';
    codeInput.disabled = !isAdmin;
    [teacherSelect, nameInput, startInput, endInput].forEach((el) => {
      el.disabled = !isAdmin;
    });
    nameInput.value = '';
    startInput.value = addDaysIso(7);
    endInput.value = addDaysIso(97);
    activeLegacySchedule = setScheduleInputs('', !isAdmin);
    editBtn?.classList.add('hidden');
    closeBtn.classList.add('hidden');
    cancelBtn?.classList.toggle('hidden', !isAdmin);
    saveBtn.classList.toggle('hidden', !isAdmin);
    saveBtn.disabled = false;
    saveBtn.textContent = 'Tạo lớp học';
    metaEl.textContent = 'Tạo mới lớp học và phân công giảng viên phụ trách.';
    return;
  }

  const cachedCls = prefetchedClasses?.find((c) => c.id === selectedClassId);
  const cls = cachedCls ?? (await ctx.container.repos.classes.findById(selectedClassId))?.toDTO();
  if (!cls) return;
  const isClosed = cls.status === ClassStatus.CLOSED;
  const editingNow = isAdmin && isEditMode && !isClosed;

  document.getElementById('detail-title').textContent = `${cls.classCode} — ${cls.className}`;
  courseSelect.value = cls.courseId;
  courseSelect.disabled = true;
  teacherSelect.value = cls.teacherId;
  codeInput.value = cls.classCode;
  codeInput.disabled = true;
  nameInput.value = cls.className;
  startInput.value = cls.startDate;
  endInput.value = cls.endDate;
  activeLegacySchedule = setScheduleInputs(cls.schedule || '', !editingNow);
  metaEl.textContent = `${formatDateVN(cls.startDate)} → ${formatDateVN(cls.endDate)} · Trạng thái: ${formatStatusLabel(cls.status)}`;

  [teacherSelect, nameInput, startInput, endInput].forEach((el) => {
    el.disabled = !editingNow;
  });
  editBtn?.classList.toggle('hidden', !isAdmin || isClosed || editingNow);
  cancelBtn?.classList.toggle('hidden', !editingNow);
  saveBtn.classList.toggle('hidden', !editingNow);
  saveBtn.disabled = false;
  saveBtn.textContent = 'Lưu thay đổi';
  closeBtn.classList.toggle('hidden', !isAdmin || editingNow);
  closeBtn.disabled = false;
  closeBtn.textContent = isClosed ? 'Mở lại lớp học' : 'Đóng lớp học';
}

async function init() {
  const classRtTables = ['classes', 'courses', 'enrollments'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'classes',
    realtimeTables: ['notifications', 'result_discussions', ...classRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, classRtTables)) return;
      if (isCreateMode || isEditMode) return;
      await renderClasses();
    },
  });
  if (!ctx) return;

  const isAdmin = ctx.currentUser.role === UserRole.ADMIN;
  document.getElementById('btn-new-class')?.classList.toggle('hidden', !isAdmin);
  if (!isAdmin) {
    document.title = 'F1.2.2 — Lớp học của tôi | LexisEdu LMS';
    const eyebrowEl = document.getElementById('classes-page-eyebrow');
    const headingEl = document.getElementById('classes-page-heading');
    const listHeadingEl = document.getElementById('classes-list-heading');
    if (eyebrowEl) eyebrowEl.textContent = 'F1.2.2 · LỚP HỌC CỦA TÔI';
    if (headingEl) headingEl.textContent = 'Lớp học của tôi';
    if (listHeadingEl) listHeadingEl.textContent = 'Lớp học của tôi';
  }

  await populateDropdowns();

  ['filter-search', 'filter-course', 'filter-status'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', renderClasses);
    document.getElementById(id)?.addEventListener('change', renderClasses);
  });

  document.getElementById('btn-clear-filter')?.addEventListener('click', () => {
    document.getElementById('filter-search').value = '';
    document.getElementById('filter-course').value = '';
    document.getElementById('filter-status').value = '';
    renderClasses();
  });

  document.getElementById('btn-new-class')?.addEventListener('click', () => {
    isCreateMode = true;
    isEditMode = false;
    renderClasses();
    renderDetail();
  });

  document.getElementById('btn-edit-class')?.addEventListener('click', async () => {
    if (!isAdmin || isCreateMode) return;
    isEditMode = true;
    await renderDetail();
    document.getElementById('class-name')?.focus();
  });

  document.getElementById('btn-cancel-class')?.addEventListener('click', () => {
    isCreateMode = false;
    isEditMode = false;
    renderClasses();
    renderDetail();
  });

  const courseEl = document.getElementById('class-course');
  const courseErrEl = document.getElementById('err-class-course');
  const teacherEl = document.getElementById('class-teacher');
  const teacherErrEl = document.getElementById('err-class-teacher');
  const codeEl = document.getElementById('class-code');
  const codeErrEl = document.getElementById('err-class-code');
  const nameEl = document.getElementById('class-name');
  const nameErrEl = document.getElementById('err-class-name');
  const startEl = document.getElementById('class-start');
  const startErrEl = document.getElementById('err-class-start');
  const endEl = document.getElementById('class-end');
  const endErrEl = document.getElementById('err-class-end');

  courseEl?.addEventListener('change', () => setFieldError(courseEl, courseErrEl, validateClassCourse(courseEl.value)));
  teacherEl?.addEventListener('change', () => setFieldError(teacherEl, teacherErrEl, validateClassTeacher(teacherEl.value)));
  codeEl?.addEventListener('input', () => setFieldError(codeEl, codeErrEl, validateClassCode(codeEl.value)));
  nameEl?.addEventListener('input', () => setFieldError(nameEl, nameErrEl, validateClassName(nameEl.value)));
  const syncDateErrors = () => {
    const { startMsg, endMsg } = validateClassDates(startEl.value, endEl.value);
    setFieldError(startEl, startErrEl, startMsg);
    setFieldError(endEl, endErrEl, endMsg);
  };
  startEl?.addEventListener('input', syncDateErrors);
  startEl?.addEventListener('change', syncDateErrors);
  endEl?.addEventListener('input', syncDateErrors);
  endEl?.addEventListener('change', syncDateErrors);

  getScheduleDayCheckboxes().forEach((cb) => {
    cb.addEventListener('change', () => {
      if (!isAdmin || (!isCreateMode && !isEditMode)) return;
      const day = cb.value;
      if (cb.checked) {
        const firstExisting = getOrderedScheduleSlots().find((s) => s.startTime || s.endTime);
        activeScheduleSlots.set(day, {
          startTime: firstExisting?.startTime || '',
          endTime: firstExisting?.endTime || '',
        });
        activeLegacySchedule = '';
      } else {
        activeScheduleSlots.delete(day);
      }
      renderScheduleSlots(false);
    });
  });

  document.getElementById('btn-apply-common-time')?.addEventListener('click', () => {
    const slots = getOrderedScheduleSlots();
    if (slots.length < 2) return;
    const base = slots[0];
    if (!base.startTime || !base.endTime) {
      updateScheduleValidationUi(true);
      document.querySelector(`[data-slot-start="${base.day}"]`)?.focus();
      return;
    }
    slots.forEach((s) => {
      activeScheduleSlots.set(s.day, { startTime: base.startTime, endTime: base.endTime });
    });
    renderScheduleSlots(false);
    updateScheduleValidationUi(true);
  });

  const classForm = document.getElementById('class-form');
  classForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isAdmin || (!isCreateMode && !isEditMode)) return;
    const courseMsg = validateClassCourse(courseEl.value);
    const teacherMsg = validateClassTeacher(teacherEl.value);
    const codeMsg = validateClassCode(codeEl.value);
    const nameMsg = validateClassName(nameEl.value);
    const { startMsg, endMsg } = validateClassDates(startEl.value, endEl.value);
    const orderedSlots = getOrderedScheduleSlots();
    const { firstErrorMsg: schedMsg, firstErrorDay } = updateScheduleValidationUi(true);
    setFieldError(courseEl, courseErrEl, courseMsg);
    setFieldError(teacherEl, teacherErrEl, teacherMsg);
    setFieldError(codeEl, codeErrEl, codeMsg);
    setFieldError(nameEl, nameErrEl, nameMsg);
    setFieldError(startEl, startErrEl, startMsg);
    setFieldError(endEl, endErrEl, endMsg);
    if (courseMsg || teacherMsg || codeMsg || nameMsg || startMsg || endMsg || schedMsg) {
      if (courseMsg) courseEl.focus();
      else if (teacherMsg) teacherEl.focus();
      else if (codeMsg) codeEl.focus();
      else if (nameMsg) nameEl.focus();
      else if (startMsg) startEl.focus();
      else if (endMsg) endEl.focus();
      else if (firstErrorDay) {
        const slot = activeScheduleSlots.get(firstErrorDay);
        const sel = !slot?.startTime
          ? `[data-slot-start="${firstErrorDay}"]`
          : `[data-slot-end="${firstErrorDay}"]`;
        document.querySelector(sel)?.focus();
      }
      return;
    }

    const formattedSchedule = formatSchedule({ slots: orderedSlots }) || activeLegacySchedule || '';
    const submitBtn = document.getElementById('btn-save-class');
    await withButtonBusy(submitBtn, 'Đang lưu...', async () => {
      try {
        const payload = {
          courseId: courseEl.value,
          teacherId: teacherEl.value,
          classCode: codeEl.value,
          className: nameEl.value,
          startDate: startEl.value,
          endDate: endEl.value,
          schedule: formattedSchedule,
        };
        if (isCreateMode) {
          const created = await ctx.container.services.academicService.createClass(ctx.currentUser, payload);
          isCreateMode = false;
          isEditMode = false;
          selectedClassId = created.id;
          showToast(`Đã mở lớp ${created.classCode}.`, 'success');
        } else {
          const updated = await ctx.container.services.academicService.updateClass(ctx.currentUser, selectedClassId, payload);
          isEditMode = false;
          showToast(`Đã cập nhật lớp ${updated.classCode}.`, 'success');
        }
        clearFieldErrors(getClassErrorPairs());
        await renderClasses();
      } catch (err) {
        const msg = err.message || 'Không lưu được lớp học.';
        if (/mã lớp|tồn tại/i.test(msg)) {
          setFieldError(codeEl, codeErrEl, msg);
          codeEl.focus();
        } else if (/khóa học/i.test(msg)) {
          setFieldError(courseEl, courseErrEl, msg);
          courseEl.focus();
        } else if (/giảng viên/i.test(msg)) {
          setFieldError(teacherEl, teacherErrEl, msg);
          teacherEl.focus();
        } else if (/tên lớp/i.test(msg)) {
          setFieldError(nameEl, nameErrEl, msg);
          nameEl.focus();
        } else if (/ngày khai giảng|ngày kết thúc/i.test(msg)) {
          setFieldError(endEl, endErrEl, msg);
          endEl.focus();
        } else {
          showToast(msg, 'error');
        }
      }
    });
  });

  const closeToggleBtn = document.getElementById('btn-toggle-close');
  closeToggleBtn?.addEventListener('click', async () => {
    await withButtonBusy(closeToggleBtn, 'Đang xử lý...', async () => {
      try {
        const current = await ctx.container.repos.classes.findById(selectedClassId);
        const nextStatus = current.status === ClassStatus.CLOSED ? ClassStatus.ACTIVE : ClassStatus.CLOSED;
        const updated = await ctx.container.services.academicService.closeOrReopenClass(ctx.currentUser, selectedClassId, nextStatus);
        isEditMode = false;
        showToast(`Lớp ${updated.classCode} đã chuyển sang ${formatStatusLabel(updated.status)}.`, 'warning');
        await renderClasses();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  await renderClasses();
}

runPageInit(init);
