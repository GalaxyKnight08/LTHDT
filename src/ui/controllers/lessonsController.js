import { UserRole } from '../../domain/enums/LmsEnums.js';
import {
  bootstrapProtectedPage,
  clearFieldErrors,
  matchesRealtimeTables,
  renderScheduleChipsHtml,
  runPageInit,
  setFieldError,
  withButtonBusy,
} from '../shared/appShell.js';
import {
  STORAGE_LIMITS,
  buildMaterialStoragePath,
  getFileDisplayLabel,
  inferMaterialFileType,
  openDisplayFileInNewTab,
  parseSupabaseStorageUrl,
  validateUploadFile,
} from '../shared/storageHelper.js';
import { escapeHtml, showToast } from '../shared/toast.js';

function getLessonErrorPairs() {
  return [
    [document.getElementById('lesson-title-input'), document.getElementById('err-lesson-title-input')],
    [document.getElementById('lesson-order-input'), document.getElementById('err-lesson-order-input')],
  ];
}

function getMaterialErrorPairs() {
  return [
    [document.getElementById('mat-file'), document.getElementById('err-mat-file')],
    [document.getElementById('mat-title'), document.getElementById('err-mat-title')],
    [document.getElementById('mat-url'), document.getElementById('err-mat-url')],
  ];
}

function validateLessonTitle(val) {
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return 'Tiêu đề bài học không được để trống.';
  if (trimmed.length < 2) return 'Tiêu đề bài học phải có ít nhất 2 ký tự.';
  return '';
}

function validateLessonOrder(val) {
  const raw = String(val ?? '').trim();
  const n = Number(raw);
  if (!raw || !Number.isInteger(n) || n < 1) return 'Thứ tự bài học phải là số nguyên >= 1.';
  return '';
}

function validateMaterialTitle(val) {
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return 'Tên học liệu không được để trống.';
  if (trimmed.length < 2) return 'Tên học liệu phải có ít nhất 2 ký tự.';
  return '';
}

function validateMaterialUrl(val, hasFile) {
  const trimmed = String(val ?? '').trim();
  if (!hasFile && !trimmed) return 'Vui lòng chọn tệp từ máy tính hoặc dán đường dẫn URL học liệu.';
  if (trimmed && !/^(https?:\/\/|\/|\.\/|\.\.\/|data:audio\/|data:image\/)/i.test(trimmed)) {
    return 'Đường dẫn URL phải bắt đầu bằng https:// hoặc http://.';
  }
  return '';
}

let ctx = null;
let selectedClassId = null;
let selectedLessonId = null;
let isCreateMode = false;
let isEditMode = false;
let cachedLessons = [];
let isReorderMode = false;
let reorderSnapshot = null;
let ignoreLessonRealtimeUntil = 0;

function suppressOwnRealtimeEcho(ms = 1500) {
  ignoreLessonRealtimeUntil = Date.now() + ms;
}

function exitReorderMode({ restore = false } = {}) {
  if (restore && reorderSnapshot) {
    cachedLessons = reorderSnapshot.map((l) => ({ ...l }));
  }
  isReorderMode = false;
  reorderSnapshot = null;
}

function syncOrderToolbar(lessonsCount) {
  const editOrderBtn = document.getElementById('btn-edit-order');
  const cancelOrderBtn = document.getElementById('btn-cancel-order');
  const saveOrderBtn = document.getElementById('btn-save-order');
  const orderHint = document.getElementById('lessons-order-hint');
  const canReorder = lessonsCount >= 2;
  editOrderBtn?.classList.toggle('hidden', isReorderMode || !canReorder);
  cancelOrderBtn?.classList.toggle('hidden', !isReorderMode);
  saveOrderBtn?.classList.toggle('hidden', !isReorderMode);
  orderHint?.classList.toggle('hidden', !isReorderMode);
}

function formatBytes(bytes) {
  if (!bytes) return '0 KB';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function sortLessons(list) {
  return [...list].sort((a, b) => a.orderIndex - b.orderIndex || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

function syncPublishedControlState(isEditable, isCreate) {
  const pubLabel = document.getElementById('lesson-published-label');
  const pubHint = document.getElementById('lesson-published-hint');
  if (pubLabel) {
    pubLabel.classList.toggle('cursor-not-allowed', !isEditable);
    pubLabel.classList.toggle('opacity-70', !isEditable);
    pubLabel.classList.toggle('cursor-pointer', isEditable);
  }
  if (pubHint) {
    pubHint.textContent = isCreate
      ? 'Bài học mới mặc định lưu ở trạng thái Bản nháp.'
      : isEditable
        ? 'Bấm Lưu thay đổi để áp dụng trạng thái xuất bản.'
        : 'Bấm Sửa để bật/tắt xuất bản.';
  }
}

async function renderLessons({ refresh = false } = {}) {
  if (!selectedClassId) return;
  if (refresh) {
    cachedLessons = sortLessons(await ctx.container.services.learningService.listLessonsByClass(ctx.currentUser, selectedClassId));
  }
  const lessons = cachedLessons;
  document.getElementById('lessons-count').textContent = `Thứ tự bài học (${lessons.length} bài)`;
  syncOrderToolbar(lessons.length);

  if (!isCreateMode && (!selectedLessonId || !lessons.some((l) => l.id === selectedLessonId))) {
    selectedLessonId = lessons[0]?.id || null;
  }

  const listHost = document.getElementById('lessons-list');
  if (lessons.length === 0) {
    listHost.innerHTML = `<div class="rounded border border-light-outline-variant p-6 text-center text-light-on-surface-variant">Chưa có bài học nào cho lớp này.</div>`;
  } else {
    listHost.innerHTML = lessons
      .map((l, idx) => {
        const selected = !isCreateMode && l.id === selectedLessonId;
        const pubBadge = l.isPublished
          ? `<span class="px-2 py-0.5 rounded-sm bg-light-secondary-container text-light-on-secondary-container font-label text-label-sm">Đã xuất bản</span>`
          : `<span class="px-2 py-0.5 rounded-sm bg-light-surface-container-high text-light-on-surface-variant font-label text-label-sm">Bản nháp</span>`;
        const reorderBtnsHtml = isReorderMode
          ? `<div class="flex flex-col gap-1 shrink-0">
              <button type="button" data-move-up="${escapeHtml(l.id)}" ${idx === 0 ? 'disabled' : ''} aria-label="Di chuyển lên" class="w-8 h-8 inline-flex items-center justify-center rounded border border-light-outline-variant bg-light-surface-container-lowest text-light-on-surface-variant hover:bg-light-surface-container disabled:opacity-30"><span class="material-symbols-outlined text-[16px]" aria-hidden="true">arrow_upward</span></button>
              <button type="button" data-move-down="${escapeHtml(l.id)}" ${idx === lessons.length - 1 ? 'disabled' : ''} aria-label="Di chuyển xuống" class="w-8 h-8 inline-flex items-center justify-center rounded border border-light-outline-variant bg-light-surface-container-lowest text-light-on-surface-variant hover:bg-light-surface-container disabled:opacity-30"><span class="material-symbols-outlined text-[16px]" aria-hidden="true">arrow_downward</span></button>
            </div>`
          : '';
        return `
          <div class="rounded p-gutter-md border flex items-start justify-between gap-2 transition-colors ${
          selected ? 'bg-light-surface-container-low border-light-primary' : 'bg-light-surface-container-lowest border-light-outline-variant hover:bg-light-surface-container-low'
        }">
            <button type="button" data-lesson-card="${escapeHtml(l.id)}" class="flex-1 text-left flex items-start gap-2 min-w-0 rounded">
              <span class="font-mono text-mono-md text-light-primary pt-0.5 tabular-nums">${String(l.orderIndex).padStart(2, '0')}</span>
              <div class="min-w-0">
                <h3 class="font-title text-title-md text-light-on-surface truncate">${escapeHtml(l.title)}</h3>
                <div class="flex flex-wrap items-center gap-2 mt-1">
                  ${pubBadge}
                  <span class="font-body text-body-md text-light-on-surface-variant tabular-nums">${l.materials.length} học liệu · ${l.completedStudentCount} HV đã học</span>
                </div>
              </div>
            </button>
            ${reorderBtnsHtml}
          </div>
        `;
      })
      .join('');
  }

  listHost.querySelectorAll('[data-lesson-card]').forEach((btn) => {
    btn.addEventListener('click', () => {
      isCreateMode = false;
      isEditMode = false;
      selectedLessonId = btn.dataset.lessonCard;
      renderLessons();
    });
  });

  // Chỉ đổi thứ tự tạm trong bộ nhớ; đồng bộ lên máy chủ 1 lần duy nhất khi bấm "Lưu thứ tự".
  const moveLessonLocally = (lessonId, direction) => {
    if (!isReorderMode) return;
    const idx = cachedLessons.findIndex((l) => l.id === lessonId);
    const targetIdx = direction === 'UP' ? idx - 1 : idx + 1;
    if (idx === -1 || targetIdx < 0 || targetIdx >= cachedLessons.length) return;
    const next = [...cachedLessons];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    cachedLessons = next.map((l, i) => ({ ...l, orderIndex: i + 1 }));
    renderLessons();
  };

  listHost.querySelectorAll('[data-move-up]').forEach((btn) => {
    btn.addEventListener('click', () => moveLessonLocally(btn.dataset.moveUp, 'UP'));
  });

  listHost.querySelectorAll('[data-move-down]').forEach((btn) => {
    btn.addEventListener('click', () => moveLessonLocally(btn.dataset.moveDown, 'DOWN'));
  });

  renderEditor(lessons);
}

function renderEditor(lessons) {
  const heading = document.getElementById('lesson-editor-heading');
  const titleEl = document.getElementById('lesson-title-input');
  const orderEl = document.getElementById('lesson-order-input');
  const pubEl = document.getElementById('lesson-published');
  const descEl = document.getElementById('lesson-desc-input');
  const delBtn = document.getElementById('delete-lesson-btn');
  const delHint = document.getElementById('delete-lesson-hint');
  const editBtn = document.getElementById('btn-edit-lesson');
  const cancelBtn = document.getElementById('btn-cancel-lesson');
  const saveBtn = document.getElementById('btn-save-lesson');
  const matSection = document.getElementById('materials-section');
  const matList = document.getElementById('materials-list');
  clearFieldErrors(getLessonErrorPairs());
  clearFieldErrors(getMaterialErrorPairs());

  if (isCreateMode || !selectedLessonId) {
    heading.textContent = 'Thêm bài học mới';
    titleEl.value = '';
    orderEl.value = String((lessons[lessons.length - 1]?.orderIndex ?? 0) + 1);
    pubEl.checked = false;
    descEl.value = '';
    [titleEl, orderEl, pubEl, descEl].forEach((el) => {
      el.disabled = !isCreateMode;
    });
    syncPublishedControlState(isCreateMode, isCreateMode);
    delBtn.classList.add('hidden');
    delHint.textContent = '';
    editBtn?.classList.add('hidden');
    cancelBtn?.classList.toggle('hidden', !isCreateMode);
    saveBtn?.classList.toggle('hidden', !isCreateMode);
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Tạo bài học';
    }
    matSection.classList.add('hidden');
    return;
  }

  const lesson = lessons.find((l) => l.id === selectedLessonId);
  if (!lesson) return;
  const editingNow = isEditMode;

  heading.textContent = lesson.title;
  titleEl.value = lesson.title;
  orderEl.value = String(lesson.orderIndex);
  pubEl.checked = lesson.isPublished;
  descEl.value = lesson.description || '';
  [titleEl, orderEl, pubEl, descEl].forEach((el) => {
    el.disabled = !editingNow;
  });
  syncPublishedControlState(editingNow, false);
  editBtn?.classList.toggle('hidden', editingNow);
  cancelBtn?.classList.toggle('hidden', !editingNow);
  saveBtn?.classList.toggle('hidden', !editingNow);
  if (saveBtn) {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Lưu thay đổi';
  }
  delBtn.classList.toggle('hidden', editingNow);
  delHint.classList.toggle('hidden', editingNow);
  matSection.classList.remove('hidden');

  if (lesson.canDelete) {
    delBtn.disabled = false;
    delBtn.className = 'inline-flex items-center gap-2 px-gutter-md py-2 rounded bg-light-error-container text-light-on-error-container border border-light-outline-variant hover:bg-light-error hover:text-light-on-error font-label text-label-lg';
    delHint.textContent = 'Chưa có học viên học — Có thể xóa kèm học liệu đính kèm';
  } else {
    delBtn.disabled = true;
    delBtn.className = 'inline-flex items-center gap-2 px-gutter-md py-2 rounded bg-light-surface-container-highest text-light-on-surface-variant border border-light-outline-variant cursor-not-allowed opacity-70 font-label text-label-lg';
    delHint.textContent = `Đã có ${lesson.progressRecordCount} lượt học — Đã khóa xóa`;
  }

  if (lesson.materials.length === 0) {
    matList.innerHTML = `<div class="p-4 rounded border border-dashed border-light-outline-variant text-light-on-surface-variant text-body-md">Bài học này chưa có học liệu số đính kèm.</div>`;
  } else {
    matList.innerHTML = lesson.materials
      .map((m) => {
        const displaySource = getFileDisplayLabel(m.fileUrl);
        return `
        <div class="rounded bg-light-surface-container-low border border-light-outline-variant px-gutter-md py-gutter-sm flex items-center justify-between gap-2">
          <div class="min-w-0">
            <div class="font-label text-label-lg text-light-on-surface truncate">${escapeHtml(m.title)}</div>
            <div class="font-mono text-[12px] text-light-on-surface-variant truncate">${escapeHtml(m.fileType)} · ${formatBytes(m.fileSize)} · ${escapeHtml(displaySource)}</div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" data-open-mat="${escapeHtml(m.fileUrl)}" class="px-3 py-1.5 rounded bg-light-surface-container-lowest text-light-primary border border-light-outline-variant hover:bg-light-surface-container font-label text-label-sm">Mở</button>
            <button type="button" data-del-mat="${escapeHtml(m.id)}" data-del-mat-url="${escapeHtml(m.fileUrl)}" aria-label="Xóa học liệu" class="w-9 h-9 rounded bg-light-surface-container-lowest text-light-error border border-light-outline-variant hover:bg-light-error-container inline-flex items-center justify-center">
              <span class="material-symbols-outlined text-[18px]" aria-hidden="true">delete</span>
            </button>
          </div>
        </div>
      `;
      })
      .join('');

    matList.querySelectorAll('[data-open-mat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await openDisplayFileInNewTab(ctx.container, btn.dataset.openMat);
        } catch (err) {
          showToast(err.message || 'Không mở được tệp học liệu.', 'error');
        }
      });
    });

    matList.querySelectorAll('[data-del-mat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (btn.disabled) return;
        const fileUrl = btn.dataset.delMatUrl || '';
        const originalHtml = btn.innerHTML;
        btn.disabled = true;
        btn.classList.add('opacity-50');
        btn.innerHTML = `<span class="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" aria-hidden="true"></span>`;
        try {
          await ctx.container.services.learningService.deleteMaterial(ctx.currentUser, btn.dataset.delMat);
          const parsed = parseSupabaseStorageUrl(fileUrl);
          if (parsed && parsed.bucket === 'materials' && ctx.container.supabaseClient?.storageRemove) {
            try {
              await ctx.container.supabaseClient.storageRemove('materials', [parsed.path]);
            } catch {
              // Giữ xóa DB thành công ngay cả khi tệp trên Storage đã bị dọn trước đó
            }
          }
          cachedLessons = cachedLessons.map((l) =>
            l.id === selectedLessonId
              ? { ...l, materials: l.materials.filter((m) => m.id !== btn.dataset.delMat) }
              : l
          );
          showToast('Đã xóa học liệu khỏi bài học.', 'warning');
          renderLessons();
        } catch (err) {
          btn.disabled = false;
          btn.classList.remove('opacity-50');
          btn.innerHTML = originalHtml;
          showToast(err.message, 'error');
        }
      });
    });
  }
}

async function init() {
  const lessonRtTables = ['lessons', 'materials', 'lesson_progress'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'lessons-edit',
    allowedRoles: [UserRole.TEACHER],
    realtimeTables: ['notifications', 'result_discussions', ...lessonRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, lessonRtTables)) return;
      if (Date.now() < ignoreLessonRealtimeUntil) return;
      if (evt?.table === 'lessons' && evt?.record?.class_id && evt.record.class_id !== selectedClassId) return;
      if (isCreateMode || isEditMode || isReorderMode) return;
      if (!selectedClassId) return;
      await renderLessons({ refresh: true });
    },
  });
  if (!ctx) return;

  const classes = await ctx.container.services.academicService.listClasses(ctx.currentUser);
  const classSelect = document.getElementById('select-class');
  if (classes.length === 0) {
    classSelect.innerHTML = `<option value="">Bạn chưa được phân công lớp học nào</option>`;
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
    exitReorderMode({ restore: false });
    selectedClassId = classSelect.value;
    selectedLessonId = null;
    isCreateMode = false;
    isEditMode = false;
    syncClassScheduleChips();
    renderLessons({ refresh: true });
  });

  document.getElementById('btn-edit-order')?.addEventListener('click', () => {
    if (cachedLessons.length < 2) return;
    isCreateMode = false;
    isEditMode = false;
    reorderSnapshot = cachedLessons.map((l) => ({ ...l }));
    isReorderMode = true;
    renderLessons();
  });

  document.getElementById('btn-cancel-order')?.addEventListener('click', () => {
    exitReorderMode({ restore: true });
    renderLessons();
  });

  const saveOrderBtn = document.getElementById('btn-save-order');
  saveOrderBtn?.addEventListener('click', async () => {
    if (!isReorderMode) return;
    const orderedIds = cachedLessons.map((l) => l.id);
    const snapshotIds = (reorderSnapshot || []).map((l) => l.id);
    const isUnchanged =
      orderedIds.length === snapshotIds.length && orderedIds.every((id, i) => id === snapshotIds[i]);
    if (isUnchanged) {
      exitReorderMode({ restore: false });
      showToast('Thứ tự bài học không có thay đổi.', 'info');
      renderLessons();
      return;
    }

    await withButtonBusy(saveOrderBtn, 'Đang lưu...', async () => {
      try {
        suppressOwnRealtimeEcho();
        const synced = await ctx.container.services.learningService.saveLessonOrder(
          ctx.currentUser,
          selectedClassId,
          orderedIds
        );
        const syncedMap = new Map((synced || []).map((dto) => [dto.id, dto]));
        cachedLessons = sortLessons(
          cachedLessons.map((l, idx) => {
            const dto = syncedMap.get(l.id);
            return dto
              ? { ...l, orderIndex: dto.orderIndex, updatedAt: dto.updatedAt }
              : { ...l, orderIndex: idx + 1 };
          })
        );
        exitReorderMode({ restore: false });
        showToast('Đã lưu thứ tự bài học.', 'success');
        renderLessons();
      } catch (err) {
        showToast(err.message || 'Không lưu được thứ tự bài học.', 'error');
      }
    });
  });

  document.getElementById('btn-new-lesson')?.addEventListener('click', () => {
    if (isReorderMode) exitReorderMode({ restore: true });
    isCreateMode = true;
    isEditMode = false;
    renderLessons();
  });

  document.getElementById('btn-edit-lesson')?.addEventListener('click', () => {
    if (isCreateMode || !selectedLessonId) return;
    if (isReorderMode) exitReorderMode({ restore: true });
    isEditMode = true;
    renderLessons();
    document.getElementById('lesson-title-input')?.focus();
  });

  document.getElementById('btn-cancel-lesson')?.addEventListener('click', () => {
    isCreateMode = false;
    isEditMode = false;
    renderLessons();
  });

  const lessonTitleEl = document.getElementById('lesson-title-input');
  const lessonTitleErrEl = document.getElementById('err-lesson-title-input');
  const lessonOrderEl = document.getElementById('lesson-order-input');
  const lessonOrderErrEl = document.getElementById('err-lesson-order-input');
  lessonTitleEl?.addEventListener('input', () => setFieldError(lessonTitleEl, lessonTitleErrEl, validateLessonTitle(lessonTitleEl.value)));
  lessonOrderEl?.addEventListener('input', () => setFieldError(lessonOrderEl, lessonOrderErrEl, validateLessonOrder(lessonOrderEl.value)));

  document.getElementById('lesson-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isCreateMode && !isEditMode) return;
    const titleMsg = validateLessonTitle(lessonTitleEl.value);
    const orderMsg = validateLessonOrder(lessonOrderEl.value);
    setFieldError(lessonTitleEl, lessonTitleErrEl, titleMsg);
    setFieldError(lessonOrderEl, lessonOrderErrEl, orderMsg);
    if (titleMsg || orderMsg) {
      (titleMsg ? lessonTitleEl : lessonOrderEl).focus();
      return;
    }

    const saveLessonBtn = document.getElementById('btn-save-lesson');
    await withButtonBusy(saveLessonBtn, 'Đang lưu...', async () => {
      try {
        const payload = {
          classId: selectedClassId,
          title: lessonTitleEl.value,
          orderIndex: Number(lessonOrderEl.value),
          isPublished: document.getElementById('lesson-published').checked,
          description: document.getElementById('lesson-desc-input').value,
        };
        if (isCreateMode) {
          suppressOwnRealtimeEcho();
          const created = await ctx.container.services.learningService.createLesson(ctx.currentUser, payload);
          isCreateMode = false;
          isEditMode = false;
          selectedLessonId = created.id;
          cachedLessons = sortLessons([
            ...cachedLessons,
            { ...created, materials: [], progressRecordCount: 0, completedStudentCount: 0, canDelete: true, myCompleted: false, myCompletedAt: null },
          ]);
          showToast('Đã thêm bài học mới vào lớp.', 'success');
        } else {
          suppressOwnRealtimeEcho();
          const updated = await ctx.container.services.learningService.updateLesson(ctx.currentUser, selectedLessonId, payload);
          isEditMode = false;
          cachedLessons = sortLessons(cachedLessons.map((l) => (l.id === selectedLessonId ? { ...l, ...updated } : l)));
          showToast('Đã lưu cập nhật bài học.', 'success');
        }
        clearFieldErrors(getLessonErrorPairs());
        renderLessons();
      } catch (err) {
        const msg = err.message || 'Không lưu được bài học.';
        if (/thứ tự/i.test(msg)) {
          setFieldError(lessonOrderEl, lessonOrderErrEl, msg);
          lessonOrderEl.focus();
        } else if (/tiêu đề|tên bài học/i.test(msg)) {
          setFieldError(lessonTitleEl, lessonTitleErrEl, msg);
          lessonTitleEl.focus();
        } else {
          showToast(msg, 'error');
        }
      }
    });
  });

  const delLessonBtn = document.getElementById('delete-lesson-btn');
  delLessonBtn?.addEventListener('click', async () => {
    await withButtonBusy(delLessonBtn, 'Đang xóa...', async () => {
      try {
        suppressOwnRealtimeEcho();
        await ctx.container.services.learningService.deleteLesson(ctx.currentUser, selectedLessonId);
        if (isReorderMode) {
          exitReorderMode({ restore: false });
        }
        cachedLessons = cachedLessons.filter((l) => l.id !== selectedLessonId);
        selectedLessonId = null;
        showToast('Đã xóa bài học và học liệu đính kèm.', 'warning');
        renderLessons();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  const matFileInput = document.getElementById('mat-file');
  const matFileErrEl = document.getElementById('err-mat-file');
  const matTitleEl = document.getElementById('mat-title');
  const matTitleErrEl = document.getElementById('err-mat-title');
  const matUrlEl = document.getElementById('mat-url');
  const matUrlErrEl = document.getElementById('err-mat-url');
  const matStatusEl = document.getElementById('mat-upload-status');

  matTitleEl?.addEventListener('input', () => setFieldError(matTitleEl, matTitleErrEl, validateMaterialTitle(matTitleEl.value)));
  matUrlEl?.addEventListener('input', () => {
    const hasFile = Boolean(matFileInput?.files?.[0]);
    setFieldError(matUrlEl, matUrlErrEl, validateMaterialUrl(matUrlEl.value, hasFile));
  });
  matFileInput?.addEventListener('change', () => {
    const file = matFileInput.files?.[0];
    if (!file) {
      setFieldError(matFileInput, matFileErrEl, '');
      if (matStatusEl) matStatusEl.textContent = 'Chọn tệp để tải lên khi bấm "Thêm", hoặc dán đường dẫn URL bên dưới.';
      return;
    }
    try {
      if (!ctx.container.supabaseClient?.storageUpload) {
        throw new Error('Chế độ dữ liệu mẫu không hỗ trợ tải tệp trực tiếp. Vui lòng dán đường dẫn URL.');
      }
      validateUploadFile(file, { maxBytes: STORAGE_LIMITS.MATERIALS_MAX_BYTES, label: 'tệp học liệu' });
      setFieldError(matFileInput, matFileErrEl, '');
      setFieldError(matUrlEl, matUrlErrEl, '');
      if (matTitleEl && !matTitleEl.value.trim()) {
        matTitleEl.value = file.name;
        setFieldError(matTitleEl, matTitleErrEl, '');
      }
      const typeEl = document.getElementById('mat-type');
      if (typeEl) typeEl.value = inferMaterialFileType(file);
      if (matStatusEl) matStatusEl.textContent = `Đã chọn: ${file.name} (${formatBytes(file.size)}) — sẵn sàng tải lên.`;
    } catch (err) {
      setFieldError(matFileInput, matFileErrEl, err.message);
      if (matStatusEl) matStatusEl.textContent = 'Chọn tệp để tải lên khi bấm "Thêm", hoặc dán đường dẫn URL bên dưới.';
    }
  });

  document.getElementById('material-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('btn-add-material');
    const file = matFileInput?.files?.[0] || null;
    const urlInputVal = matUrlEl.value.trim();

    let fileErr = '';
    if (file) {
      try {
        if (!ctx.container.supabaseClient?.storageUpload) {
          throw new Error('Chế độ dữ liệu mẫu không hỗ trợ tải tệp trực tiếp. Vui lòng dán đường dẫn URL.');
        }
        validateUploadFile(file, { maxBytes: STORAGE_LIMITS.MATERIALS_MAX_BYTES, label: 'tệp học liệu' });
      } catch (err) {
        fileErr = err.message;
      }
    }
    const titleErr = validateMaterialTitle(matTitleEl.value);
    const urlErr = validateMaterialUrl(urlInputVal, Boolean(file) && !fileErr);
    setFieldError(matFileInput, matFileErrEl, fileErr);
    setFieldError(matTitleEl, matTitleErrEl, titleErr);
    setFieldError(matUrlEl, matUrlErrEl, urlErr);
    if (fileErr || titleErr || urlErr) {
      (fileErr ? matFileInput : titleErr ? matTitleEl : matUrlEl).focus();
      return;
    }

    await withButtonBusy(submitBtn, file ? 'Đang tải...' : 'Đang lưu...', async () => {
      try {
        let fileUrl = urlInputVal;
        let fileSize = 0;

        if (file) {
          if (matStatusEl) matStatusEl.textContent = `Đang tải lên "${file.name}"...`;

          const objectPath = buildMaterialStoragePath(selectedClassId, file.name);
          const uploaded = await ctx.container.supabaseClient.storageUpload('materials', objectPath, file, {
            contentType: file.type || undefined,
          });
          fileUrl = uploaded.authenticatedUrl;
          fileSize = file.size;
        }

        const createdMat = await ctx.container.services.learningService.addMaterial(ctx.currentUser, {
          lessonId: selectedLessonId,
          title: matTitleEl.value,
          fileType: document.getElementById('mat-type').value,
          fileUrl,
          fileSize,
        });
        cachedLessons = cachedLessons.map((l) =>
          l.id === selectedLessonId
            ? { ...l, materials: [...l.materials, createdMat] }
            : l
        );
        document.getElementById('material-form').reset();
        clearFieldErrors(getMaterialErrorPairs());
        if (matStatusEl) matStatusEl.textContent = 'Chọn tệp để tải lên khi bấm "Thêm", hoặc dán đường dẫn URL bên dưới.';
        showToast(file ? 'Đã tải tệp và thêm học liệu số vào bài học.' : 'Đã thêm học liệu số vào bài học.', 'success');
        renderLessons();
      } catch (err) {
        const msg = err.message || 'Không thêm được học liệu.';
        if (/đường dẫn|url|giao thức/i.test(msg)) {
          setFieldError(matUrlEl, matUrlErrEl, msg);
          matUrlEl.focus();
        } else if (/tên học liệu/i.test(msg)) {
          setFieldError(matTitleEl, matTitleErrEl, msg);
          matTitleEl.focus();
        } else if (file) {
          setFieldError(matFileInput, matFileErrEl, msg);
          matFileInput.focus();
        } else {
          showToast(msg, 'error');
        }
      }
    });
  });

  await renderLessons({ refresh: true });
}

runPageInit(init);
