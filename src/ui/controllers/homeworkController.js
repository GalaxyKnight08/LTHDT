import { getAssessmentSkillConfig, parseSkillSections, serializeSkillSections } from '../../domain/entities/Assessment.js';
import { AssessmentType, SubmissionStatus, UserRole } from '../../domain/enums/LmsEnums.js';
import {
  bootstrapProtectedPage,
  formatDateTimeVN,
  isTypingInForm,
  matchesRealtimeTables,
  renderScheduleChipsHtml,
  runPageInit,
  setFieldError,
  withButtonBusy,
} from '../shared/appShell.js';
import {
  STORAGE_LIMITS,
  buildSubmissionStoragePath,
  getFileDisplayLabel,
  parseSupabaseStorageUrl,
  toggleInlineFilePreview,
  validateUploadFile,
} from '../shared/storageHelper.js';
import { escapeHtml, showToast } from '../shared/toast.js';

let ctx = null;
let selectedClassId = '';
let selectedAssessmentId = null;
let cachedHomeworkItems = [];
let enrolledClasses = [];
const editingDraftIds = new Set();

function syncClassScheduleChips() {
  const schedHost = document.getElementById('select-class-schedule');
  if (!schedHost) return;
  const activeCls = selectedClassId ? enrolledClasses.find((c) => c.id === selectedClassId) : null;
  schedHost.innerHTML = activeCls ? renderScheduleChipsHtml(activeCls.schedule) : '';
}

async function renderHomework({ refresh = true } = {}) {
  if (refresh) {
    cachedHomeworkItems = await ctx.container.services.assessmentService.listStudentAssessments(ctx.currentUser, {
      type: AssessmentType.HOMEWORK,
    });
  }
  const items = selectedClassId
    ? cachedHomeworkItems.filter((x) => x.assessment.classId === selectedClassId)
    : cachedHomeworkItems;

  const listHost = document.getElementById('hw-list');
  if (items.length === 0) {
    listHost.innerHTML = `<div class="p-6 rounded border border-light-outline-variant text-center text-light-on-surface-variant">${
      selectedClassId ? 'Lớp này chưa có bài tập thường xuyên nào.' : 'Bạn chưa có bài tập thường xuyên nào.'
    }</div>`;
    document.getElementById('hw-detail').innerHTML = `<div class="text-light-on-surface-variant">Chưa có bài tập để hiển thị.</div>`;
    return;
  }

  if (!selectedAssessmentId || !items.some((x) => x.assessment.id === selectedAssessmentId)) {
    selectedAssessmentId = items[0].assessment.id;
  }

  listHost.innerHTML = items
    .map((item) => {
      const a = item.assessment;
      const sub = item.submission;
      const selected = a.id === selectedAssessmentId;
      let statusLabel = 'Chưa làm';
      let badgeCls = 'bg-light-surface-container-high text-light-on-surface-variant';
      if (sub?.status === SubmissionStatus.IN_PROGRESS) {
        statusLabel = 'Bản nháp';
      } else if (sub?.status === SubmissionStatus.SUBMITTED) {
        statusLabel = 'Đã nộp (Chờ chấm)';
        badgeCls = 'bg-light-secondary-container text-light-on-secondary-container';
      } else if (sub?.status === SubmissionStatus.GRADED) {
        statusLabel = `Đã chấm (${item.result?.averageScore ?? '—'})`;
        badgeCls = 'bg-light-primary text-light-on-primary';
      }
      return `
        <button type="button" data-hw-id="${escapeHtml(a.id)}" class="w-full text-left rounded p-gutter-md border flex flex-col gap-1 transition-colors ${
        selected ? 'bg-light-surface-container-low border-light-primary' : 'bg-light-surface-container-lowest border-light-outline-variant hover:bg-light-surface-container-low'
      }">
          <div class="flex items-center justify-between gap-2 w-full">
            <span class="px-2 py-0.5 rounded-sm font-label text-label-sm ${badgeCls}">${statusLabel}</span>
            <span class="font-mono text-mono-md text-light-primary">${escapeHtml(item.classCode)}</span>
          </div>
          <h3 class="font-title text-title-md text-light-on-surface">${escapeHtml(a.title)}</h3>
          <p class="font-body text-body-md text-light-on-surface-variant tabular-nums">Hạn nộp: ${formatDateTimeVN(a.dueAt)}</p>
        </button>
      `;
    })
    .join('');

  listHost.querySelectorAll('[data-hw-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedAssessmentId = btn.dataset.hwId;
      renderHomework({ refresh: false });
    });
  });

  const active = items.find((x) => x.assessment.id === selectedAssessmentId);
  const a = active.assessment;
  const sub = active.submission;
  const isLocked = sub?.status === SubmissionStatus.GRADED;
  const isDraft = sub?.status === SubmissionStatus.IN_PROGRESS;
  const isDraftEditing = !isDraft || editingDraftIds.has(a.id);
  const isInputLocked = isLocked || (isDraft && !isDraftEditing);
  const isStorageFile = Boolean(sub?.fileUrl && parseSupabaseStorageUrl(sub.fileUrl));
  const skillCfg = getAssessmentSkillConfig(a);
  const parsedParts = parseSkillSections(sub?.content || '', skillCfg.activeSkills);
  const answerBlockHtml = skillCfg.splitBySkills
    ? `<div class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="font-label text-label-lg">Bài làm chia theo kỹ năng</span>
          <span class="px-2 py-0.5 rounded-sm bg-light-secondary-container text-light-on-secondary-container font-label text-label-sm">${skillCfg.activeSkills.map((s) => escapeHtml(s.label)).join(' · ')}</span>
        </div>
        ${skillCfg.activeSkills
          .map(
            (s) => `
          <label class="flex flex-col gap-1">
            <span class="font-label text-label-sm text-light-on-surface">${escapeHtml(s.label)} <span class="font-mono text-light-primary">(${s.weight}%)</span></span>
            <textarea data-hw-skill="${escapeHtml(s.key)}" rows="4" ${isInputLocked ? 'disabled' : ''} placeholder="${
              s.key === 'speaking'
                ? 'Nhập ghi chú hoặc dàn ý Speaking (nếu có tệp ghi âm, tải lên ở mục đính kèm bên dưới)...'
                : `Nhập bài làm / đáp án phần ${escapeHtml(s.label)}...`
            }" class="w-full rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-body text-body-md disabled:bg-light-surface-container-low">${escapeHtml(parsedParts[s.key] || '')}</textarea>
          </label>`
          )
          .join('')}
        <span id="err-hw-content" role="alert" class="hidden font-label text-label-sm text-light-error"></span>
      </div>`
    : `<label class="flex flex-col gap-1">
        <span class="font-label text-label-lg">Nội dung bài làm trực tuyến</span>
        <textarea id="hw-content" rows="6" ${isInputLocked ? 'disabled' : ''} aria-describedby="err-hw-content" class="w-full rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-body text-body-md disabled:bg-light-surface-container-low">${escapeHtml(sub?.content || '')}</textarea>
        <span id="err-hw-content" role="alert" class="hidden font-label text-label-sm text-light-error"></span>
      </label>`;
  const detailHost = document.getElementById('hw-detail');

  detailHost.innerHTML = `
    <header class="flex flex-wrap items-start justify-between gap-2 pb-gutter-md border-b border-light-outline-variant">
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-label text-label-sm text-light-on-surface-variant">${escapeHtml(active.classCode)} · BÀI TẬP THƯỜNG XUYÊN</span>
          <span class="px-2 py-0.5 rounded-sm font-label text-label-sm ${
            isLocked
              ? 'bg-light-primary text-light-on-primary'
              : isDraft
                ? 'bg-light-secondary-container text-light-on-secondary-container'
                : sub?.status === SubmissionStatus.SUBMITTED
                  ? 'bg-light-secondary-container text-light-on-secondary-container'
                  : 'bg-light-surface-container-high text-light-on-surface-variant'
          }">${
            isLocked
              ? `Đã chấm (${active.result?.averageScore ?? '—'})`
              : isDraft
                ? 'Bản nháp'
                : sub?.status === SubmissionStatus.SUBMITTED
                  ? 'Đã nộp (Chờ chấm)'
                  : 'Chưa làm'
          }</span>
        </div>
        <h2 class="font-headline text-headline-md text-light-on-surface mt-1">${escapeHtml(a.title)}</h2>
      </div>
      <span class="font-mono text-mono-md text-light-primary tabular-nums">Hạn: ${formatDateTimeVN(a.dueAt)}</span>
    </header>
    <div class="rounded bg-light-surface-container-low border border-light-outline-variant p-gutter-md flex flex-col gap-2">
      <div class="font-body text-body-md text-light-on-surface whitespace-pre-wrap"><strong>Yêu cầu đề bài:</strong> ${escapeHtml(a.description || 'Hoàn thành theo hướng dẫn trên lớp.')}</div>
      ${
        a.attachmentUrl
          ? `<div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-light-outline-variant">
              <span class="font-mono text-[12px] text-light-on-surface-variant truncate">${escapeHtml(getFileDisplayLabel(a.attachmentUrl))}</span>
              <button id="btn-open-asm-prompt" type="button" class="px-3 py-1 rounded bg-light-surface-container-lowest border border-light-outline-variant text-light-primary hover:bg-light-surface-container font-label text-label-sm shrink-0">Xem trực tiếp</button>
            </div>
            <div id="hw-prompt-preview" class="hidden"></div>`
          : ''
      }
    </div>
    ${answerBlockHtml}
    <div class="flex flex-col gap-2">
      <label class="flex flex-col gap-1">
        <span class="font-label text-label-lg">Tải tệp bài làm (PDF, Audio, Ảnh — tối đa 15 MB)</span>
        <input id="hw-file-input" type="file" accept=".pdf,audio/*,image/png,image/jpeg" ${isInputLocked ? 'disabled' : ''} aria-describedby="err-hw-file hw-upload-status" class="w-full rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-1.5 font-body text-body-md disabled:bg-light-surface-container-low">
        <span id="err-hw-file" role="alert" class="hidden font-label text-label-sm text-light-error"></span>
        <span id="hw-upload-status" class="font-label text-label-sm text-light-on-surface-variant">${
          isStorageFile
            ? `Đã đính kèm: ${escapeHtml(getFileDisplayLabel(sub.fileUrl))}`
            : 'Chọn tệp từ máy tính để tải lên, hoặc dán liên kết bên dưới.'
        }</span>
      </label>
      <label class="flex flex-col gap-1">
        <span class="font-label text-label-lg">Liên kết đính kèm ngoài (tùy chọn)</span>
        <div class="flex flex-wrap gap-2 items-center">
          <input id="hw-file-url" type="hidden" value="${escapeHtml(sub?.fileUrl || '')}">
          <input id="hw-external-url" type="text" value="${isStorageFile ? '' : escapeHtml(sub?.fileUrl || '')}" ${isInputLocked ? 'disabled' : ''} aria-describedby="err-hw-external-url" placeholder="${isStorageFile ? `Đã tải tệp: ${escapeHtml(getFileDisplayLabel(sub.fileUrl))}` : 'https://...'}" class="flex-1 min-w-0 rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-mono text-mono-md disabled:bg-light-surface-container-low">
          ${
            sub?.fileUrl
              ? `<button id="btn-open-hw-file" type="button" class="px-3 py-2 rounded bg-light-surface-container-lowest border border-light-outline-variant text-light-primary font-label text-label-sm hover:bg-light-surface-container shrink-0">Xem trực tiếp</button>`
              : ''
          }
        </div>
        <span id="err-hw-external-url" role="alert" class="hidden font-label text-label-sm text-light-error"></span>
        <div id="hw-file-preview" class="hidden"></div>
      </label>
    </div>
    <footer class="pt-gutter-md border-t border-light-outline-variant flex flex-wrap items-center justify-between gap-2">
      ${
        isLocked
          ? `<span class="font-label text-label-lg text-light-primary">Bài đã được chấm (${active.result?.averageScore}) — Không thể nộp lại</span>
             <a href="f1.4.4-grading.html" class="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-lg">Xem điểm &amp; Nhận xét</a>`
          : `${
              isDraft && !isDraftEditing
                ? `<button id="btn-edit-draft" type="button" class="px-gutter-md py-2 rounded bg-light-surface-container-lowest border border-light-outline-variant hover:bg-light-surface-container-low font-label text-label-lg">Sửa</button>`
                : `${
                    isDraft
                      ? `<button id="btn-cancel-draft" type="button" class="px-gutter-md py-2 rounded bg-light-surface-container-lowest border border-light-outline-variant hover:bg-light-surface-container-low font-label text-label-lg">Hủy</button>`
                      : ''
                  }<button id="btn-save-draft" type="button" ${sub?.status === SubmissionStatus.SUBMITTED ? 'disabled' : ''} class="px-gutter-md py-2 rounded bg-light-surface-container-lowest border border-light-outline-variant hover:bg-light-surface-container-low font-label text-label-lg disabled:opacity-40">Lưu bản nháp</button>`
            }
             <button id="btn-submit-hw" type="button" ${sub?.status === SubmissionStatus.SUBMITTED ? 'disabled' : ''} class="px-gutter-lg py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-lg disabled:opacity-40 disabled:cursor-not-allowed">${sub?.status === SubmissionStatus.SUBMITTED ? 'Đã nộp bài' : 'Nộp bài tập'}</button>`
      }
    </footer>
  `;

  const hwContentEl = document.getElementById('hw-content');
  const hwSkillEls = [...detailHost.querySelectorAll('[data-hw-skill]')];
  const getPrimaryContentEl = () => hwContentEl || hwSkillEls[0] || null;
  const collectHomeworkContent = () => {
    if (!skillCfg.splitBySkills) return hwContentEl?.value || '';
    const values = {};
    hwSkillEls.forEach((el) => {
      values[el.dataset.hwSkill] = el.value;
    });
    return serializeSkillSections(skillCfg.activeSkills, values);
  };
  const hasAnyHomeworkText = () => {
    if (!skillCfg.splitBySkills) return Boolean((hwContentEl?.value || '').trim());
    return hwSkillEls.some((el) => Boolean(el.value.trim()));
  };
  const promptOpenBtn = document.getElementById('btn-open-asm-prompt');
  const promptPreviewHost = document.getElementById('hw-prompt-preview');
  promptOpenBtn?.addEventListener('click', async () => {
    try {
      await toggleInlineFilePreview(ctx.container, {
        hostEl: promptPreviewHost,
        fileUrl: a.attachmentUrl,
        buttonEl: promptOpenBtn,
        openLabel: 'Xem trực tiếp',
        closeLabel: 'Ẩn tệp đề bài',
      });
    } catch (err) {
      showToast(err.message || 'Không mở được tệp đề bài.', 'error');
    }
  });
  const hwContentErrEl = document.getElementById('err-hw-content');
  const hwFileInputEl = document.getElementById('hw-file-input');
  const hwFileErrEl = document.getElementById('err-hw-file');
  const hwExtUrlEl = document.getElementById('hw-external-url');
  const hwExtUrlErrEl = document.getElementById('err-hw-external-url');
  const validateHwUrl = (val) => {
    if (!val) return '';
    return /^(https?:\/\/|\/|\.\/|\.\.\/|data:audio\/)/i.test(val)
      ? ''
      : 'Liên kết đính kèm phải bắt đầu bằng https:// hoặc http://.';
  };

  hwContentEl?.addEventListener('input', () => {
    if (hwContentEl.value.trim()) setFieldError(hwContentEl, hwContentErrEl, '');
  });
  hwSkillEls.forEach((el) => {
    el.addEventListener('input', () => {
      if (hasAnyHomeworkText()) setFieldError(getPrimaryContentEl(), hwContentErrEl, '');
    });
  });

  hwExtUrlEl?.addEventListener('input', (e) => {
    const val = e.target.value.trim();
    setFieldError(hwExtUrlEl, hwExtUrlErrEl, validateHwUrl(val));
    const hidden = document.getElementById('hw-file-url');
    if (hidden && val) {
      hidden.value = val;
      setFieldError(getPrimaryContentEl(), hwContentErrEl, '');
    } else if (hidden && !isStorageFile) {
      hidden.value = '';
    }
  });

  hwFileInputEl?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) {
      setFieldError(hwFileInputEl, hwFileErrEl, '');
      return;
    }
    const statusEl = document.getElementById('hw-upload-status');
    const urlInput = document.getElementById('hw-file-url');
    try {
      if (!ctx.container.supabaseClient?.storageUpload) {
        throw new Error('Chế độ dữ liệu mẫu không hỗ trợ tải tệp trực tiếp. Vui lòng dán liên kết URL.');
      }
      validateUploadFile(file, { maxBytes: STORAGE_LIMITS.SUBMISSIONS_MAX_BYTES, label: 'tệp bài nộp' });
      setFieldError(hwFileInputEl, hwFileErrEl, '');
      if (statusEl) statusEl.textContent = `Đang tải lên "${file.name}"...`;
      const objectPath = buildSubmissionStoragePath(a.classId, ctx.currentUser.id, file.name);
      const uploaded = await ctx.container.supabaseClient.storageUpload('submissions', objectPath, file, {
        contentType: file.type || undefined,
      });
      if (urlInput) urlInput.value = uploaded.authenticatedUrl;
      if (hwExtUrlEl) {
        hwExtUrlEl.value = '';
        hwExtUrlEl.placeholder = `Đã tải tệp: ${file.name}`;
        setFieldError(hwExtUrlEl, hwExtUrlErrEl, '');
      }
      setFieldError(getPrimaryContentEl(), hwContentErrEl, '');
      if (statusEl) statusEl.textContent = `Đã tải lên "${file.name}" — bấm Lưu bản nháp hoặc Nộp bài để lưu.`;
      showToast('Đã tải tệp bài làm thành công.', 'success');
    } catch (err) {
      setFieldError(hwFileInputEl, hwFileErrEl, err.message);
      if (statusEl) statusEl.textContent = 'Chọn tệp từ máy tính để tải lên, hoặc dán liên kết bên dưới.';
      e.target.value = '';
    }
  });

  const hwFileOpenBtn = document.getElementById('btn-open-hw-file');
  const hwFilePreviewHost = document.getElementById('hw-file-preview');
  hwFileOpenBtn?.addEventListener('click', async () => {
    const rawUrl = document.getElementById('hw-file-url')?.value?.trim() || sub?.fileUrl || '';
    if (!rawUrl) return;
    try {
      await toggleInlineFilePreview(ctx.container, {
        hostEl: hwFilePreviewHost,
        fileUrl: rawUrl,
        buttonEl: hwFileOpenBtn,
        openLabel: 'Xem trực tiếp',
        closeLabel: 'Ẩn tệp',
      });
    } catch (err) {
      showToast(err.message || 'Không mở được tệp đã nộp.', 'error');
    }
  });

  document.getElementById('btn-edit-draft')?.addEventListener('click', () => {
    editingDraftIds.add(a.id);
    renderHomework({ refresh: false });
  });

  document.getElementById('btn-cancel-draft')?.addEventListener('click', () => {
    editingDraftIds.delete(a.id);
    renderHomework({ refresh: false });
  });

  const draftBtn = document.getElementById('btn-save-draft');
  draftBtn?.addEventListener('click', async () => {
    const extVal = hwExtUrlEl?.value?.trim() || '';
    const urlMsg = validateHwUrl(extVal);
    if (urlMsg) {
      setFieldError(hwExtUrlEl, hwExtUrlErrEl, urlMsg);
      hwExtUrlEl.focus();
      return;
    }
    await withButtonBusy(draftBtn, 'Đang lưu...', async () => {
      try {
        await ctx.container.services.assessmentService.saveHomeworkDraft(ctx.currentUser, {
          assessmentId: a.id,
          content: collectHomeworkContent(),
          fileUrl: document.getElementById('hw-file-url').value || null,
        });
        editingDraftIds.delete(a.id);
        showToast('Đã lưu bản nháp bài tập.', 'success');
        await renderHomework();
      } catch (err) {
        if (/đường dẫn|url|giao thức/i.test(err.message || '')) {
          setFieldError(hwExtUrlEl, hwExtUrlErrEl, err.message);
          hwExtUrlEl?.focus();
        } else {
          showToast(err.message, 'error');
        }
      }
    });
  });

  const submitHwBtn = document.getElementById('btn-submit-hw');
  submitHwBtn?.addEventListener('click', async () => {
    const contentVal = collectHomeworkContent();
    const fileUrlVal = document.getElementById('hw-file-url')?.value?.trim() || '';
    const extVal = hwExtUrlEl?.value?.trim() || '';
    const urlMsg = validateHwUrl(extVal);
    setFieldError(hwExtUrlEl, hwExtUrlErrEl, urlMsg);
    if (urlMsg) {
      hwExtUrlEl.focus();
      return;
    }
    if (!hasAnyHomeworkText() && !fileUrlVal) {
      const targetEl = getPrimaryContentEl();
      setFieldError(targetEl, hwContentErrEl, 'Vui lòng nhập nội dung bài làm hoặc đính kèm tệp/liên kết trước khi nộp.');
      targetEl?.focus();
      return;
    }
    setFieldError(getPrimaryContentEl(), hwContentErrEl, '');
    await withButtonBusy(submitHwBtn, 'Đang nộp...', async () => {
      try {
        await ctx.container.services.assessmentService.submitHomework(ctx.currentUser, {
          assessmentId: a.id,
          content: contentVal,
          fileUrl: fileUrlVal || null,
        });
        editingDraftIds.delete(a.id);
        showToast('Đã nộp bài tập thành công.', 'success');
        await renderHomework();
      } catch (err) {
        const msg = err.message || 'Không nộp được bài tập.';
        if (/nội dung|đính kèm/i.test(msg)) {
          const targetEl = getPrimaryContentEl();
          setFieldError(targetEl, hwContentErrEl, msg);
          targetEl?.focus();
        } else if (/đường dẫn|url|giao thức/i.test(msg)) {
          setFieldError(hwExtUrlEl, hwExtUrlErrEl, msg);
          hwExtUrlEl?.focus();
        } else {
          showToast(msg, 'error');
        }
      }
    });
  });
}

async function init() {
  const hwRtTables = ['assessments', 'submissions', 'assessment_results'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'homework',
    allowedRoles: [UserRole.STUDENT],
    realtimeTables: ['notifications', 'result_discussions', ...hwRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, hwRtTables)) return;
      if (isTypingInForm()) return;
      await renderHomework({ refresh: true });
    },
  });
  if (!ctx) return;

  enrolledClasses = await ctx.container.services.academicService.listClasses(ctx.currentUser);
  const classSelect = document.getElementById('select-class');
  if (classSelect) {
    classSelect.innerHTML =
      enrolledClasses.length === 0
        ? `<option value="">Bạn chưa được ghi danh lớp nào</option>`
        : `<option value="">Tất cả lớp đang học (${enrolledClasses.length})</option>${enrolledClasses
            .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.classCode)} · ${escapeHtml(c.className)}</option>`)
            .join('')}`;
    classSelect.addEventListener('change', () => {
      selectedClassId = classSelect.value;
      selectedAssessmentId = null;
      syncClassScheduleChips();
      renderHomework({ refresh: false });
    });
  }
  syncClassScheduleChips();
  await renderHomework({ refresh: true });
}

runPageInit(init);
