import { UserRole } from '../../domain/enums/LmsEnums.js';
import { bootstrapProtectedPage, formatDateTimeVN, matchesRealtimeTables, renderScheduleChipsHtml, runPageInit, withButtonBusy } from '../shared/appShell.js';
import { getFileDisplayLabel, openDisplayFileInNewTab, parseSupabaseStorageUrl } from '../shared/storageHelper.js';
import { escapeHtml, showToast } from '../shared/toast.js';

let ctx = null;
let selectedClassId = null;
let selectedLessonId = null;
let cachedCurriculum = null;

async function renderCurriculum({ refresh = false } = {}) {
  if (!selectedClassId) return;
  if (refresh || !cachedCurriculum) {
    cachedCurriculum = await ctx.container.services.learningService.getStudentCurriculum(ctx.currentUser, selectedClassId);
  }
  const data = cachedCurriculum;

  document.getElementById('student-progress-text').textContent =
    `${data.completedCount} / ${data.totalCount} bài (${data.completionPercent}%)`;
  document.getElementById('student-progress-bar').style.width = `${data.completionPercent}%`;

  const listHost = document.getElementById('curriculum-list');
  if (data.lessons.length === 0) {
    listHost.innerHTML = `<div class="p-6 rounded border border-light-outline-variant text-center text-light-on-surface-variant">Lớp học chưa xuất bản bài học nào.</div>`;
    document.getElementById('curriculum-detail').innerHTML = `<div class="text-light-on-surface-variant">Chưa có nội dung hiển thị.</div>`;
    return;
  }

  if (!selectedLessonId || !data.lessons.some((l) => l.id === selectedLessonId)) {
    selectedLessonId = data.lessons[0].id;
  }

  listHost.innerHTML = data.lessons
    .map((l) => {
      const selected = l.id === selectedLessonId;
      const badge = l.myCompleted
        ? `<span class="px-2 py-0.5 rounded-sm bg-light-secondary-container text-light-on-secondary-container font-label text-label-sm">Đã hoàn thành</span>`
        : `<span class="px-2 py-0.5 rounded-sm bg-light-surface-container-high text-light-on-surface-variant font-label text-label-sm">Đang học</span>`;
      return `
        <button type="button" data-cur-lesson="${escapeHtml(l.id)}" class="w-full text-left rounded p-gutter-md border flex items-start gap-2 transition-colors ${
        selected ? 'bg-light-surface-container-low border-light-primary' : 'bg-light-surface-container-lowest border-light-outline-variant hover:bg-light-surface-container-low'
      }">
          <span class="font-mono text-mono-md text-light-primary pt-0.5 tabular-nums">${String(l.orderIndex).padStart(2, '0')}</span>
          <div class="min-w-0">
            <h3 class="font-title text-title-md text-light-on-surface">${escapeHtml(l.title)}</h3>
            <div class="flex flex-wrap items-center gap-2 mt-1">
              ${badge}
              <span class="font-body text-body-md text-light-on-surface-variant">${l.materials.length} học liệu</span>
            </div>
          </div>
        </button>
      `;
    })
    .join('');

  listHost.querySelectorAll('[data-cur-lesson]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedLessonId = btn.dataset.curLesson;
      renderCurriculum();
    });
  });

  const active = data.lessons.find((l) => l.id === selectedLessonId);
  const detailHost = document.getElementById('curriculum-detail');
  const matsHtml =
    active.materials.length === 0
      ? `<div class="p-4 rounded border border-dashed border-light-outline-variant text-light-on-surface-variant">Bài học chưa có học liệu số đính kèm.</div>`
      : active.materials
          .map((m) => {
            const subtitle = `${m.fileType} · ${getFileDisplayLabel(m.fileUrl)}`;
            return `
            <div class="rounded bg-light-surface-container-low border border-light-outline-variant px-gutter-md py-gutter-sm flex items-center justify-between gap-2">
              <div class="min-w-0">
                <div class="font-label text-label-lg text-light-on-surface truncate">${escapeHtml(m.title)}</div>
                <div class="font-mono text-[12px] text-light-on-surface-variant truncate">${escapeHtml(subtitle)}</div>
              </div>
              <a href="${escapeHtml(m.fileUrl)}" data-open-mat-url="${escapeHtml(m.fileUrl)}" target="_blank" rel="noopener noreferrer" class="px-3 py-1.5 rounded bg-light-surface-container-lowest border border-light-outline-variant text-light-primary font-label text-label-sm hover:bg-light-surface-container shrink-0">Mở học liệu</a>
            </div>
          `;
          })
          .join('');

  const completeAction = active.myCompleted
    ? `<span class="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-light-secondary-container text-light-on-secondary-container font-label text-label-sm"><span class="material-symbols-outlined text-[16px]" aria-hidden="true">check_circle</span> Hoàn thành lúc ${formatDateTimeVN(active.myCompletedAt)}</span>`
    : `<button id="btn-complete-lesson" type="button" class="inline-flex items-center gap-2 px-gutter-lg py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-lg"><span class="material-symbols-outlined text-[18px]" aria-hidden="true">task_alt</span><span>Đánh dấu đã hoàn thành</span></button>`;

  detailHost.innerHTML = `
    <header class="pb-gutter-md border-b border-light-outline-variant">
      <span class="font-label text-label-sm text-light-primary">BÀI ${String(active.orderIndex).padStart(2, '0')} · ĐÃ XUẤT BẢN</span>
      <h2 class="font-headline text-headline-md text-light-on-surface mt-1">${escapeHtml(active.title)}</h2>
      <p class="font-body text-body-md text-light-on-surface-variant mt-2">${escapeHtml(active.description || 'Không có mô tả thêm.')}</p>
    </header>
    <div class="flex flex-col gap-gutter-sm">
      <h3 class="font-title text-title-md">Tài liệu học tập</h3>
      ${matsHtml}
    </div>
    <footer class="pt-gutter-md border-t border-light-outline-variant flex flex-wrap items-center justify-between gap-2">
      <span class="font-body text-body-md text-light-on-surface-variant">Hoàn thành tất cả bài học để đủ điều kiện xét chứng chỉ.</span>
      ${completeAction}
    </footer>
  `;

  detailHost.querySelectorAll('[data-open-mat-url]').forEach((link) => {
    link.addEventListener('click', async (e) => {
      const rawUrl = link.dataset.openMatUrl || '';
      if (!parseSupabaseStorageUrl(rawUrl)) return;
      e.preventDefault();
      try {
        await openDisplayFileInNewTab(ctx.container, rawUrl);
      } catch (err) {
        showToast(err.message || 'Không mở được tệp học liệu.', 'error');
      }
    });
  });

  const completeBtn = document.getElementById('btn-complete-lesson');
  completeBtn?.addEventListener('click', async () => {
    await withButtonBusy(completeBtn, 'Đang lưu...', async () => {
      try {
        await ctx.container.services.learningService.markLessonCompleted(ctx.currentUser, {
          enrollmentId: data.enrollment.id,
          lessonId: active.id,
        });
        showToast('Đã ghi nhận hoàn thành bài học.', 'success');
        await renderCurriculum({ refresh: true });
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

async function init() {
  const curRtTables = ['lessons', 'materials', 'lesson_progress'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'curriculum',
    allowedRoles: [UserRole.STUDENT],
    realtimeTables: ['notifications', 'result_discussions', ...curRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, curRtTables)) return;
      if (evt?.table === 'lessons' && evt?.record?.class_id && evt.record.class_id !== selectedClassId) return;
      if (!selectedClassId) return;
      await renderCurriculum({ refresh: true });
    },
  });
  if (!ctx) return;

  const classes = await ctx.container.services.academicService.listClasses(ctx.currentUser);
  const classSelect = document.getElementById('select-class');
  if (classes.length === 0) {
    classSelect.innerHTML = `<option value="">Bạn chưa được ghi danh lớp nào</option>`;
    return;
  }

  classSelect.innerHTML = classes
    .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.classCode)} · ${escapeHtml(c.className)}</option>`)
    .join('');
  selectedClassId = classes[0].id;
  const schedHost = document.getElementById('select-class-schedule');
  const syncClassScheduleChips = () => {
    const activeCls = classes.find((c) => c.id === selectedClassId);
    if (schedHost) schedHost.innerHTML = renderScheduleChipsHtml(activeCls?.schedule);
  };
  syncClassScheduleChips();

  classSelect.addEventListener('change', () => {
    selectedClassId = classSelect.value;
    selectedLessonId = null;
    cachedCurriculum = null;
    syncClassScheduleChips();
    renderCurriculum({ refresh: true });
  });

  await renderCurriculum({ refresh: true });
}

runPageInit(init);
