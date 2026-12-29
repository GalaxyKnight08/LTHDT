import { ClassStatus, EnrollmentStatus, UserRole } from '../../domain/enums/LmsEnums.js';
import {
  bootstrapProtectedPage,
  formatDateVN,
  formatStatusLabel,
  matchesRealtimeTables,
  renderScheduleChipsHtml,
  runPageInit,
  setFieldError,
  withButtonBusy,
} from '../shared/appShell.js';
import { escapeHtml, showToast } from '../shared/toast.js';

let ctx = null;
let selectedClassId = null;

async function renderMasterClasses() {
  const search = document.getElementById('filter-search').value;
  const classes = await ctx.container.services.academicService.listClasses(ctx.currentUser, { search });
  const host = document.getElementById('master-classes-list');
  document.getElementById('classes-count').textContent = `${classes.length} lớp`;

  if (classes.length === 0) {
    host.innerHTML = `<div class="p-6 text-center text-light-on-surface-variant">Chưa có lớp học nào.</div>`;
    document.getElementById('detail-roster-body').innerHTML = '';
    return;
  }

  if (!selectedClassId || !classes.some((c) => c.id === selectedClassId)) {
    selectedClassId = classes[0].id;
  }

  host.innerHTML = classes
    .map((c) => {
      const active = c.id === selectedClassId;
      return `
        <button type="button" data-class-id="${escapeHtml(c.id)}" class="w-full text-left p-gutter-md border-b border-light-outline-variant flex items-center justify-between gap-2 ${
        active ? 'bg-light-surface-container-low border-l-4 border-l-light-primary' : 'bg-light-surface-container-lowest hover:bg-light-surface-container-low'
      }">
          <div class="min-w-0">
            <div class="font-mono text-[12px] text-light-primary">${escapeHtml(c.classCode)}</div>
            <div class="font-label text-label-lg text-light-on-surface truncate">${escapeHtml(c.className)}</div>
            <div class="font-body text-body-md text-light-on-surface-variant truncate">${escapeHtml(c.teacherName)}</div>
            ${renderScheduleChipsHtml(c.schedule)}
          </div>
          <span class="font-mono text-mono-md px-2 py-0.5 rounded bg-light-surface-container border border-light-outline-variant shrink-0">${c.studentCount} HV</span>
        </button>
      `;
    })
    .join('');

  host.querySelectorAll('button[data-class-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedClassId = btn.dataset.classId;
      renderMasterClasses();
    });
  });

  await renderDetailRoster(classes);
}

async function renderDetailRoster(prefetchedClasses = null) {
  const isAdmin = ctx.currentUser.role === UserRole.ADMIN;
  const classList = prefetchedClasses ?? (await ctx.container.services.academicService.listClasses(ctx.currentUser));
  const cls = classList.find((c) => c.id === selectedClassId);
  if (!cls) return;

  document.getElementById('detail-class-title').textContent = `${cls.classCode} — ${cls.className}`;
  document.getElementById('detail-class-meta').textContent = `GV: ${cls.teacherName} · Khai giảng: ${formatDateVN(cls.startDate)} · Trạng thái: ${formatStatusLabel(cls.status)}`;
  const schedHost = document.getElementById('detail-class-schedule');
  if (schedHost) schedHost.innerHTML = renderScheduleChipsHtml(cls.schedule);

  const isClosedClass = cls.status === ClassStatus.CLOSED;
  const [roster, allActiveStudents] = await Promise.all([
    ctx.container.services.academicService.getClassRoster(ctx.currentUser, selectedClassId),
    isAdmin && !isClosedClass
      ? ctx.container.services.academicService.listAvailableStudents()
      : Promise.resolve([]),
  ]);
  const studyingCount = roster.filter((r) => r.status === EnrollmentStatus.STUDYING).length;
  const completedCount = roster.filter((r) => r.status === EnrollmentStatus.COMPLETED).length;
  const droppedCount = roster.filter((r) => r.status === EnrollmentStatus.DROPPED).length;

  document.getElementById('summary-studying').textContent = String(studyingCount);
  document.getElementById('summary-completed').textContent = String(completedCount);
  document.getElementById('summary-dropped').textContent = String(droppedCount);

  const enrollBox = document.getElementById('enroll-form-box');
  enrollBox.classList.toggle('hidden', !isAdmin);
  if (isAdmin) {
    const select = document.getElementById('select-student-enroll');
    const submitBtn = document.getElementById('btn-enroll-submit');
    if (isClosedClass) {
      select.innerHTML = `<option value="">Lớp học đã đóng — không tiếp nhận ghi danh</option>`;
      select.disabled = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Đã đóng · Không thể ghi danh';
      submitBtn.className = 'px-gutter-lg py-2 rounded bg-light-error-container text-light-on-error-container border border-light-error font-label text-label-lg cursor-not-allowed';
      setFieldError(select, document.getElementById('err-select-student-enroll'), '');
    } else {
      const enrolledIds = new Set(roster.filter((r) => r.status !== EnrollmentStatus.DROPPED).map((r) => r.studentId));
      const available = allActiveStudents.filter((s) => !enrolledIds.has(s.id));
      select.innerHTML = available.length
        ? available.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.fullName)} (${escapeHtml(s.phone || s.email)})</option>`).join('')
        : `<option value="">Tất cả học viên hoạt động đã có trong lớp</option>`;
      select.disabled = available.length === 0;
      submitBtn.disabled = available.length === 0;
      submitBtn.textContent = 'Ghi danh học viên';
      submitBtn.className = 'px-gutter-lg py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-lg disabled:opacity-50 disabled:cursor-not-allowed';
      setFieldError(select, document.getElementById('err-select-student-enroll'), '');
    }
  }

  const tbody = document.getElementById('detail-roster-body');
  if (roster.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-light-on-surface-variant">Chưa có học viên nào ghi danh lớp này.</td></tr>`;
    return;
  }

  tbody.innerHTML = roster
    .map((r) => {
      const statusControl = isAdmin
        ? `<select data-enrollment-id="${escapeHtml(r.id)}" aria-label="Trạng thái học viên ${escapeHtml(r.studentName)}" class="min-w-[155px] rounded bg-light-surface-container-lowest border border-light-outline-variant px-2 py-1.5 font-label text-label-sm">
            <option value="STUDYING" ${r.status === 'STUDYING' ? 'selected' : ''}>Đang học</option>
            <option value="COMPLETED" ${r.status === 'COMPLETED' ? 'selected' : ''}>Hoàn thành</option>
            <option value="DROPPED" ${r.status === 'DROPPED' ? 'selected' : ''}>Ngừng học</option>
           </select>`
        : `<span class="px-2 py-0.5 rounded-sm bg-light-surface-container-low border border-light-outline-variant font-label text-label-sm whitespace-nowrap">${escapeHtml(formatStatusLabel(r.status))}</span>`;

      return `
        <tr class="border-b border-light-outline-variant">
          <td class="py-3 px-3">
            <div class="font-label text-label-lg text-light-on-surface">${escapeHtml(r.studentName)}</div>
            <div class="font-mono text-[12px] text-light-on-surface-variant">${escapeHtml(r.studentPhone || r.studentEmail)}</div>
          </td>
          <td class="py-3 px-3 font-mono text-mono-md">${formatDateVN(r.enrolledAt)}</td>
          <td class="py-3 px-3 font-mono text-mono-md">${r.completedAt ? formatDateVN(r.completedAt) : '—'}</td>
          <td class="py-3 px-3">${statusControl}</td>
        </tr>
      `;
    })
    .join('');

  if (isAdmin) {
    tbody.querySelectorAll('select[data-enrollment-id]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        try {
          await ctx.container.services.academicService.updateEnrollmentStatus(ctx.currentUser, sel.dataset.enrollmentId, sel.value);
          showToast('Đã cập nhật trạng thái ghi danh.', 'success');
          await renderMasterClasses();
        } catch (err) {
          showToast(err.message, 'error');
          await renderDetailRoster();
        }
      });
    });
  }
}

async function init() {
  const enrollRtTables = ['enrollments', 'classes'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'enrollments',
    realtimeTables: ['notifications', 'result_discussions', ...enrollRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, enrollRtTables)) return;
      await renderMasterClasses();
    },
  });
  if (!ctx) return;

  document.getElementById('filter-search')?.addEventListener('input', renderMasterClasses);
  const enrollSelect = document.getElementById('select-student-enroll');
  const enrollErrEl = document.getElementById('err-select-student-enroll');
  enrollSelect?.addEventListener('change', () => setFieldError(enrollSelect, enrollErrEl, ''));
  document.getElementById('enroll-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const studentId = enrollSelect.value;
    if (!studentId) {
      setFieldError(enrollSelect, enrollErrEl, 'Vui lòng chọn học viên hợp lệ để ghi danh.');
      enrollSelect.focus();
      return;
    }
    const submitBtn = document.getElementById('btn-enroll-submit');
    await withButtonBusy(submitBtn, 'Đang ghi danh...', async () => {
      try {
        await ctx.container.services.academicService.enrollStudent(ctx.currentUser, {
          classId: selectedClassId,
          studentId,
        });
        setFieldError(enrollSelect, enrollErrEl, '');
        await renderMasterClasses();
      } catch (err) {
        const msg = err.message || 'Không ghi danh được học viên.';
        setFieldError(enrollSelect, enrollErrEl, msg);
        enrollSelect.focus();
      }
    });
  });

  await renderMasterClasses();
}

runPageInit(init);
