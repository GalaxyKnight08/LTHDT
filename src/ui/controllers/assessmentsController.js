import { ASSESSMENT_SKILL_META, getAssessmentSkillConfig } from '../../domain/entities/Assessment.js';
import { AssessmentType, UserRole } from '../../domain/enums/LmsEnums.js';
import {
  bootstrapProtectedPage,
  clearFieldErrors,
  formatDateTimeVN,
  formatShortId,
  matchesRealtimeTables,
  runPageInit,
  setFieldError,
  toLocalDatetimeInput,
  withButtonBusy,
} from '../shared/appShell.js';
import {
  STORAGE_LIMITS,
  buildMaterialStoragePath,
  getFileDisplayLabel,
  openDisplayFileInNewTab,
  parseSupabaseStorageUrl,
  validateUploadFile,
} from '../shared/storageHelper.js';
import { escapeHtml, showToast } from '../shared/toast.js';

function getAssessErrorPairs() {
  return [
    [document.getElementById('asm-title'), document.getElementById('err-asm-title')],
    [document.getElementById('asm-due'), document.getElementById('err-asm-due')],
    [document.getElementById('asm-duration'), document.getElementById('err-asm-duration')],
    [document.getElementById('asm-max-viol'), document.getElementById('err-asm-max-viol')],
    [document.getElementById('asm-final'), document.getElementById('err-asm-final')],
    [document.getElementById('asm-file'), document.getElementById('err-asm-file')],
    [document.getElementById('asm-attachment-url'), document.getElementById('err-asm-attachment-url')],
    [null, document.getElementById('err-rubric-sum')],
  ];
}

function validateAsmAttachmentUrl(val) {
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return '';
  if (!/^(https?:\/\/|\/|\.\/|\.\.\/)/i.test(trimmed)) {
    return 'Đường dẫn tệp đề bài phải bắt đầu bằng https:// hoặc http://.';
  }
  return '';
}

function validateAsmTitle(val) {
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return 'Tiêu đề bài tập/đề thi không được để trống.';
  if (trimmed.length < 3) return 'Tiêu đề bài tập/đề thi tối thiểu 3 ký tự.';
  return '';
}

function validateAsmDue(val) {
  if (!val || Number.isNaN(Date.parse(val))) return 'Vui lòng chọn hạn nộp hợp lệ.';
  return '';
}

function validateAsmDuration(durRaw, typeVal, isProctored) {
  const trimmed = String(durRaw ?? '').trim();
  const required = isProctored || typeVal === AssessmentType.QUIZ_EXAM;
  if (!trimmed) {
    return required ? 'Đề kiểm tra phải có thời lượng làm bài > 0 phút.' : '';
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0) {
    return required ? 'Đề kiểm tra phải có thời lượng làm bài > 0 phút.' : 'Thời lượng làm bài phải lớn hơn 0 phút.';
  }
  return '';
}

function validateAsmMaxViol(val) {
  const n = Number(val);
  if (String(val ?? '').trim() === '' || !Number.isInteger(n) || n < 1 || n > 10) {
    return 'Ngưỡng vi phạm tối đa phải là số nguyên từ 1 đến 10 lần.';
  }
  return '';
}

function validateAsmFinal(isFinal, typeVal) {
  if (isFinal && typeVal !== AssessmentType.QUIZ_EXAM) {
    return 'Chỉ đề kiểm tra (Đề kiểm tra / Thi) mới được gắn cờ Kỳ thi cuối kỳ.';
  }
  return '';
}

function distributeEvenWeights(keys) {
  const result = { listening: 0, speaking: 0, reading: 0, writing: 0 };
  if (keys.length === 0) return result;
  const base = Math.floor(100 / keys.length);
  let rem = 100 - base * keys.length;
  for (const k of keys) {
    result[k] = base + (rem > 0 ? 1 : 0);
    if (rem > 0) rem -= 1;
  }
  return result;
}

function getSelectedSkillMeta() {
  return ASSESSMENT_SKILL_META.filter((m) => document.getElementById(`skill-chk-${m.short}`)?.checked);
}

function validateRubric() {
  const selected = getSelectedSkillMeta();
  if (selected.length === 0) return 'Vui lòng chọn ít nhất một kỹ năng áp dụng cho bài đánh giá.';
  if (selected.length === 1) return '';
  let total = 0;
  for (const m of selected) {
    const raw = String(document.getElementById(`rub-${m.short}`)?.value ?? '').trim();
    const v = Number(raw);
    if (!raw || !Number.isFinite(v) || v <= 0 || v > 100) {
      return `Kỹ năng ${m.label} đang được chọn — trọng số phải nằm trong khoảng 1 – 100%.`;
    }
    total += v;
  }
  if (Math.abs(total - 100) > 0.01) {
    return `Tổng trọng số các kỹ năng đã chọn phải bằng 100% (hiện tại: ${total}%).`;
  }
  return '';
}

function buildRubricJson() {
  const selected = getSelectedSkillMeta();
  if (selected.length === 0) {
    return { listening: 25, speaking: 25, reading: 25, writing: 25, splitBySkills: false };
  }

  const weights = selected.length === 1
    ? distributeEvenWeights([selected[0].key])
    : Object.fromEntries(
        ASSESSMENT_SKILL_META.map((m) => [
          m.key,
          selected.some((skill) => skill.key === m.key)
            ? Number(document.getElementById(`rub-${m.short}`)?.value)
            : 0,
        ])
      );
  return { ...weights, splitBySkills: true };
}

function syncSkillSplitUi(isEditable) {
  const selected = getSelectedSkillMeta();
  const modeBadge = document.getElementById('rubric-mode-badge');
  const modeHint = document.getElementById('rubric-mode-hint');
  const weightHint = document.getElementById('rubric-weight-hint');
  const evenBtn = document.getElementById('btn-rubric-even');
  const sumBadge = document.getElementById('rubric-sum-badge');

  if (selected.length === 1) {
    ASSESSMENT_SKILL_META.forEach((m) => {
      const input = document.getElementById(`rub-${m.short}`);
      if (input) input.value = selected[0].key === m.key ? '100' : '0';
    });
  }

  if (modeBadge) {
    if (selected.length === 0) {
      modeBadge.textContent = 'Chưa chọn kỹ năng';
      modeBadge.className = 'px-2 py-0.5 rounded-sm bg-light-surface-container-high text-light-on-surface-variant font-label text-label-sm';
    } else if (selected.length === 1) {
      modeBadge.textContent = '1 kỹ năng · 100%';
      modeBadge.className = 'px-2 py-0.5 rounded-sm bg-light-secondary-container text-light-on-secondary-container font-label text-label-sm';
    } else {
      modeBadge.textContent = `${selected.length} kỹ năng · có trọng số`;
      modeBadge.className = 'px-2 py-0.5 rounded-sm bg-light-secondary-container text-light-on-secondary-container font-label text-label-sm';
    }
  }
  if (modeHint) {
    modeHint.textContent = selected.length === 0
      ? 'Cần chọn ít nhất một kỹ năng để tạo bài đánh giá.'
      : selected.length === 1
        ? `Học viên chỉ làm phần ${selected[0].label}; kỹ năng này được tính 100%.`
        : 'Học viên làm riêng từng kỹ năng đã chọn; nhập trọng số cho các phần, tổng phải bằng 100%.';
  }
  if (weightHint) {
    weightHint.textContent = selected.length === 0
      ? 'Chọn ít nhất một kỹ năng; từ hai kỹ năng trở lên có thể nhập trọng số.'
      : selected.length === 1
        ? 'Kỹ năng duy nhất được tự tính trọng số 100%.'
      : 'Nhập trọng số cho từng kỹ năng đã chọn (tổng = 100%).';
  }

  evenBtn?.classList.toggle('hidden', selected.length < 2);
  if (evenBtn) evenBtn.disabled = !isEditable || selected.length < 2;
  sumBadge?.classList.toggle('hidden', selected.length < 2);

  ASSESSMENT_SKILL_META.forEach((m) => {
    const chk = document.getElementById(`skill-chk-${m.short}`);
    const inp = document.getElementById(`rub-${m.short}`);
    const weightWrap = document.getElementById(`rubric-weight-${m.short}`);
    if (chk) chk.disabled = !isEditable;
    weightWrap?.classList.toggle('hidden', selected.length < 2 || !chk?.checked);
    if (inp) {
      inp.disabled = !isEditable || selected.length < 2 || !chk?.checked;
    }
  });
  updateRubricSumBadge();
}

let ctx = null;
let selectedClassId = null;
let selectedAssessmentId = null;
let isCreateMode = false;
let isEditMode = false;
let currentAttachmentUrl = null;
let pendingClearAttachment = false;

function syncAttachmentUi(isEditable) {
  const fileEl = document.getElementById('asm-file');
  const urlEl = document.getElementById('asm-attachment-url');
  const openBtn = document.getElementById('btn-open-asm-file');
  const clearBtn = document.getElementById('btn-clear-asm-file');
  const statusEl = document.getElementById('asm-upload-status');
  const effectiveUrl = pendingClearAttachment ? null : currentAttachmentUrl;
  const selectedFile = fileEl?.files?.[0] || null;
  const isStorageFile = Boolean(effectiveUrl && parseSupabaseStorageUrl(effectiveUrl));

  if (fileEl) fileEl.disabled = !isEditable;
  if (urlEl) urlEl.disabled = !isEditable;
  openBtn?.classList.toggle('hidden', !effectiveUrl);
  clearBtn?.classList.toggle('hidden', !(isEditable && (effectiveUrl || selectedFile)));
  if (statusEl) {
    if (selectedFile) {
      statusEl.textContent = `Đã chọn: ${selectedFile.name} — sẽ tải lên khi bấm lưu.`;
    } else if (pendingClearAttachment) {
      statusEl.textContent = 'Sẽ gỡ tệp đề bài đính kèm khi bấm Lưu thay đổi.';
    } else if (effectiveUrl) {
      statusEl.textContent = isStorageFile
        ? `Đang đính kèm: ${getFileDisplayLabel(effectiveUrl)}`
        : `Đang đính kèm liên kết: ${effectiveUrl}`;
    } else {
      statusEl.textContent = 'Chưa có tệp đề bài đính kèm.';
    }
  }
}

function toDatetimeLocalValue(iso) {
  return toLocalDatetimeInput(iso, 7);
}

function updateRubricSumBadge() {
  const badge = document.getElementById('rubric-sum-badge');
  const errEl = document.getElementById('err-rubric-sum');
  const selected = getSelectedSkillMeta();
  if (selected.length === 0) {
    if (errEl && !errEl.classList.contains('hidden')) {
      setFieldError(null, errEl, 'Vui lòng chọn ít nhất một kỹ năng áp dụng cho bài đánh giá.');
    }
    return;
  }
  if (selected.length === 1) {
    setFieldError(null, errEl, '');
    return;
  }
  const total = selected.reduce(
    (sum, m) => sum + (Number(document.getElementById(`rub-${m.short}`)?.value) || 0),
    0
  );
  if (badge) {
    badge.textContent = `Tổng: ${total}%`;
    badge.className =
      total === 100 && selected.length > 0
        ? 'px-2 py-0.5 rounded-sm bg-light-secondary-container text-light-on-secondary-container font-mono text-mono-md tabular-nums'
        : 'px-2 py-0.5 rounded-sm bg-light-error-container text-light-on-error-container font-mono text-mono-md tabular-nums';
  }
  setFieldError(null, errEl, validateRubric());
}

async function renderList() {
  if (!selectedClassId) return;
  const items = await ctx.container.services.assessmentService.listAssessments(ctx.currentUser, { classId: selectedClassId });
  document.getElementById('assess-count').textContent = `Danh sách bài đánh giá (${items.length})`;

  if (!isCreateMode && (!selectedAssessmentId || !items.some((a) => a.id === selectedAssessmentId))) {
    selectedAssessmentId = items[0]?.id || null;
  }

  const host = document.getElementById('assess-list');
  if (items.length === 0) {
    host.innerHTML = `<div class="p-6 rounded border border-light-outline-variant text-center text-light-on-surface-variant">Chưa có bài tập / đề thi nào trong lớp này.</div>`;
  } else {
    host.innerHTML = items
      .map((a) => {
        const selected = !isCreateMode && a.id === selectedAssessmentId;
        const typeLabel = a.isFinalExam
          ? 'Kỳ thi cuối kỳ · Giám sát'
          : a.type === AssessmentType.QUIZ_EXAM
            ? 'Đề kiểm tra · Giám sát'
            : 'Bài tập thường xuyên';
        const badgeCls = a.isFinalExam
          ? 'bg-light-primary text-light-on-primary'
          : a.type === AssessmentType.QUIZ_EXAM
            ? 'bg-light-secondary-container text-light-on-secondary-container'
            : 'bg-light-surface-container-high text-light-on-surface-variant';
        return `
          <button type="button" data-asm-id="${escapeHtml(a.id)}" class="w-full text-left rounded p-gutter-md border flex flex-col gap-1 transition-colors ${
          selected ? 'bg-light-surface-container-low border-light-primary' : 'bg-light-surface-container-lowest border-light-outline-variant hover:bg-light-surface-container-low'
        }">
            <div class="flex items-center justify-between gap-2 w-full">
              <span class="px-2 py-0.5 rounded-sm font-label text-label-sm ${badgeCls}">${typeLabel}</span>
              <span class="font-mono text-mono-md text-light-on-surface-variant">${a.durationMin ? `${a.durationMin} phút` : 'Không giới hạn'}</span>
            </div>
            <h3 class="font-title text-title-md text-light-on-surface">${escapeHtml(a.title)}</h3>
            <p class="font-body text-body-md text-light-on-surface-variant tabular-nums">Hạn: ${formatDateTimeVN(a.dueAt)} · ${a.submissionCount} bài nộp</p>
          </button>
        `;
      })
      .join('');
  }

  host.querySelectorAll('[data-asm-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      isCreateMode = false;
      isEditMode = false;
      selectedAssessmentId = btn.dataset.asmId;
      renderList();
    });
  });

  renderDetail(items);
}

function renderDetail(items) {
  const titleHeading = document.getElementById('assess-editor-title');
  const idBadge = document.getElementById('assess-id-badge');
  const titleEl = document.getElementById('asm-title');
  const typeEl = document.getElementById('asm-type');
  const dueEl = document.getElementById('asm-due');
  const durEl = document.getElementById('asm-duration');
  const violEl = document.getElementById('asm-max-viol');
  const procEl = document.getElementById('asm-proctored');
  const finalEl = document.getElementById('asm-final');
  const descEl = document.getElementById('asm-desc');
  const fileEl = document.getElementById('asm-file');
  const attUrlEl = document.getElementById('asm-attachment-url');
  const delBtn = document.getElementById('btn-del-asm');
  const delHint = document.getElementById('del-asm-hint');
  const editBtn = document.getElementById('btn-edit-asm');
  const cancelBtn = document.getElementById('btn-cancel-asm');
  const saveBtn = document.getElementById('btn-save-asm');
  const rubEls = ['rub-l', 'rub-s', 'rub-r', 'rub-w'].map((id) => document.getElementById(id));
  clearFieldErrors(getAssessErrorPairs());

  if (isCreateMode || !selectedAssessmentId) {
    titleHeading.textContent = 'Tạo bài tập / đề kiểm tra mới';
    idBadge.textContent = 'MỚI';
    idBadge.title = '';
    titleEl.value = '';
    typeEl.value = AssessmentType.HOMEWORK;
    typeEl.disabled = false;
    dueEl.value = toLocalDatetimeInput(null, 7);
    durEl.value = '';
    violEl.value = '3';
    procEl.checked = false;
    finalEl.checked = false;
    descEl.value = '';
    currentAttachmentUrl = null;
    pendingClearAttachment = false;
    if (fileEl) fileEl.value = '';
    if (attUrlEl) attUrlEl.value = '';
    ASSESSMENT_SKILL_META.forEach((m) => {
      document.getElementById(`skill-chk-${m.short}`).checked = false;
      document.getElementById(`rub-${m.short}`).value = '25';
    });
    [titleEl, dueEl, durEl, violEl, procEl, finalEl, descEl].forEach((el) => {
      if (el) el.disabled = !isCreateMode;
    });
    typeEl.disabled = !isCreateMode;
    syncAttachmentUi(isCreateMode);
    syncSkillSplitUi(isCreateMode);
    delBtn.classList.add('hidden');
    delHint.textContent = '';
    editBtn?.classList.add('hidden');
    cancelBtn?.classList.toggle('hidden', !isCreateMode);
    saveBtn?.classList.toggle('hidden', !isCreateMode);
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Lưu & phát hành';
    }
    return;
  }

  const a = items.find((item) => item.id === selectedAssessmentId);
  if (!a) return;
  const editingNow = isEditMode;

  titleHeading.textContent = a.title;
  idBadge.textContent = formatShortId(a.id);
  idBadge.title = a.id;
  titleEl.value = a.title;
  typeEl.value = a.type;
  typeEl.disabled = true;
  dueEl.value = toDatetimeLocalValue(a.dueAt);
  durEl.value = a.durationMin ? String(a.durationMin) : '';
  violEl.value = String(a.maxViolations ?? 3);
  procEl.checked = Boolean(a.isProctored);
  finalEl.checked = Boolean(a.isFinalExam);
  descEl.value = a.description || '';
  currentAttachmentUrl = a.attachmentUrl || null;
  pendingClearAttachment = false;
  if (fileEl) fileEl.value = '';
  if (attUrlEl) {
    attUrlEl.value = currentAttachmentUrl && !parseSupabaseStorageUrl(currentAttachmentUrl) ? currentAttachmentUrl : '';
  }
  const skillCfg = getAssessmentSkillConfig(a);
  const selectedSkillKeys = new Set(skillCfg.splitBySkills ? skillCfg.activeSkills.map((skill) => skill.key) : []);
  ASSESSMENT_SKILL_META.forEach((m) => {
    const val = Number(a.rubricJson?.[m.key] ?? 0);
    document.getElementById(`skill-chk-${m.short}`).checked = selectedSkillKeys.has(m.key);
    document.getElementById(`rub-${m.short}`).value = String(skillCfg.splitBySkills ? val : 25);
  });
  [titleEl, dueEl, durEl, violEl, procEl, finalEl, descEl].forEach((el) => {
    if (el) el.disabled = !editingNow;
  });
  syncAttachmentUi(editingNow);
  syncSkillSplitUi(editingNow);

  editBtn?.classList.toggle('hidden', editingNow);
  cancelBtn?.classList.toggle('hidden', !editingNow);
  saveBtn?.classList.toggle('hidden', !editingNow);
  if (saveBtn) {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Lưu thay đổi';
  }
  delBtn.classList.toggle('hidden', editingNow);
  delHint.classList.toggle('hidden', editingNow);
  if (a.canDelete) {
    delBtn.disabled = false;
    delBtn.className = 'px-gutter-md py-2 rounded bg-light-error-container text-light-on-error-container border border-light-outline-variant hover:bg-light-error hover:text-light-on-error font-label text-label-lg';
    delHint.textContent = 'Chưa có bài nộp — Cho phép xóa đề';
  } else {
    delBtn.disabled = true;
    delBtn.className = 'px-gutter-md py-2 rounded bg-light-surface-container-highest text-light-on-surface-variant cursor-not-allowed opacity-70 font-label text-label-lg';
    delHint.textContent = `Đã có ${a.submissionCount} bài nộp — Khóa xóa`;
  }
}

async function init() {
  const asmRtTables = ['assessments', 'submissions'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'assessments',
    allowedRoles: [UserRole.TEACHER],
    realtimeTables: ['notifications', 'result_discussions', ...asmRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, asmRtTables)) return;
      if (isCreateMode || isEditMode) return;
      await renderList();
    },
  });
  if (!ctx) return;

  const classes = await ctx.container.services.academicService.listClasses(ctx.currentUser);
  const select = document.getElementById('select-class');
  if (classes.length === 0) {
    select.innerHTML = `<option value="">Chưa có lớp phụ trách</option>`;
    return;
  }

  select.innerHTML = classes
    .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.classCode)} · ${escapeHtml(c.className)} (${c.studentCount} HV)</option>`)
    .join('');
  selectedClassId = classes[0].id;

  select.addEventListener('change', () => {
    selectedClassId = select.value;
    selectedAssessmentId = null;
    isCreateMode = false;
    isEditMode = false;
    renderList();
  });

  document.getElementById('btn-new-assessment')?.addEventListener('click', () => {
    isCreateMode = true;
    isEditMode = false;
    renderList();
  });

  document.getElementById('btn-edit-asm')?.addEventListener('click', async () => {
    if (isCreateMode || !selectedAssessmentId) return;
    isEditMode = true;
    await renderList();
    document.getElementById('asm-title')?.focus();
  });

  document.getElementById('btn-cancel-asm')?.addEventListener('click', () => {
    isCreateMode = false;
    isEditMode = false;
    renderList();
  });

  const applyEvenDistribution = () => {
    const keys = getSelectedSkillMeta().map((m) => m.key);
    const weights = distributeEvenWeights(keys);
    ASSESSMENT_SKILL_META.forEach((m) => {
      const inp = document.getElementById(`rub-${m.short}`);
      if (inp) inp.value = String(weights[m.key]);
    });
    syncSkillSplitUi(isCreateMode || isEditMode);
  };

  document.getElementById('btn-rubric-even')?.addEventListener('click', applyEvenDistribution);
  ASSESSMENT_SKILL_META.forEach((m) => {
    document.getElementById(`skill-chk-${m.short}`)?.addEventListener('change', () => {
      applyEvenDistribution();
    });
    document.getElementById(`rub-${m.short}`)?.addEventListener('input', updateRubricSumBadge);
  });

  const titleEl = document.getElementById('asm-title');
  const titleErrEl = document.getElementById('err-asm-title');
  const typeEl = document.getElementById('asm-type');
  const dueEl = document.getElementById('asm-due');
  const dueErrEl = document.getElementById('err-asm-due');
  const durEl = document.getElementById('asm-duration');
  const durErrEl = document.getElementById('err-asm-duration');
  const violEl = document.getElementById('asm-max-viol');
  const violErrEl = document.getElementById('err-asm-max-viol');
  const procEl = document.getElementById('asm-proctored');
  const finalEl = document.getElementById('asm-final');
  const finalErrEl = document.getElementById('err-asm-final');
  const asmFileEl = document.getElementById('asm-file');
  const asmFileErrEl = document.getElementById('err-asm-file');
  const asmAttUrlEl = document.getElementById('asm-attachment-url');
  const asmAttUrlErrEl = document.getElementById('err-asm-attachment-url');
  const rubricErrEl = document.getElementById('err-rubric-sum');

  asmAttUrlEl?.addEventListener('input', () => {
    pendingClearAttachment = false;
    setFieldError(asmAttUrlEl, asmAttUrlErrEl, validateAsmAttachmentUrl(asmAttUrlEl.value));
    syncAttachmentUi(isCreateMode || isEditMode);
  });
  asmFileEl?.addEventListener('change', () => {
    const file = asmFileEl.files?.[0];
    if (!file) {
      setFieldError(asmFileEl, asmFileErrEl, '');
      syncAttachmentUi(isCreateMode || isEditMode);
      return;
    }
    try {
      if (!ctx.container.supabaseClient?.storageUpload) {
        throw new Error('Chế độ dữ liệu mẫu không hỗ trợ tải tệp trực tiếp. Vui lòng dán đường dẫn URL.');
      }
      validateUploadFile(file, { maxBytes: STORAGE_LIMITS.MATERIALS_MAX_BYTES, label: 'tệp đề bài' });
      pendingClearAttachment = false;
      setFieldError(asmFileEl, asmFileErrEl, '');
    } catch (err) {
      setFieldError(asmFileEl, asmFileErrEl, err.message);
      asmFileEl.value = '';
    }
    syncAttachmentUi(isCreateMode || isEditMode);
  });
  document.getElementById('btn-open-asm-file')?.addEventListener('click', async () => {
    const targetUrl = pendingClearAttachment ? null : currentAttachmentUrl;
    if (!targetUrl) return;
    try {
      await openDisplayFileInNewTab(ctx.container, targetUrl);
    } catch (err) {
      showToast(err.message || 'Không mở được tệp đề bài.', 'error');
    }
  });
  document.getElementById('btn-clear-asm-file')?.addEventListener('click', () => {
    if (asmFileEl) asmFileEl.value = '';
    if (asmAttUrlEl) asmAttUrlEl.value = '';
    pendingClearAttachment = Boolean(currentAttachmentUrl);
    setFieldError(asmFileEl, asmFileErrEl, '');
    setFieldError(asmAttUrlEl, asmAttUrlErrEl, '');
    syncAttachmentUi(isCreateMode || isEditMode);
  });

  titleEl?.addEventListener('input', () => setFieldError(titleEl, titleErrEl, validateAsmTitle(titleEl.value)));
  dueEl?.addEventListener('input', () => setFieldError(dueEl, dueErrEl, validateAsmDue(dueEl.value)));
  dueEl?.addEventListener('change', () => setFieldError(dueEl, dueErrEl, validateAsmDue(dueEl.value)));
  const syncTypeDurationFinal = () => {
    setFieldError(durEl, durErrEl, validateAsmDuration(durEl.value, typeEl.value, procEl.checked));
    setFieldError(finalEl, finalErrEl, validateAsmFinal(finalEl.checked, typeEl.value));
  };
  durEl?.addEventListener('input', syncTypeDurationFinal);
  typeEl?.addEventListener('change', syncTypeDurationFinal);
  procEl?.addEventListener('change', syncTypeDurationFinal);
  finalEl?.addEventListener('change', syncTypeDurationFinal);
  violEl?.addEventListener('input', () => setFieldError(violEl, violErrEl, validateAsmMaxViol(violEl.value)));

  const assessForm = document.getElementById('assess-form');
  assessForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isCreateMode && !isEditMode) return;
    const titleMsg = validateAsmTitle(titleEl.value);
    const dueMsg = validateAsmDue(dueEl.value);
    const durMsg = validateAsmDuration(durEl.value, typeEl.value, procEl.checked);
    const violMsg = validateAsmMaxViol(violEl.value);
    const finalMsg = validateAsmFinal(finalEl.checked, typeEl.value);
    const file = asmFileEl?.files?.[0] || null;
    let fileMsg = '';
    if (file) {
      try {
        if (!ctx.container.supabaseClient?.storageUpload) {
          throw new Error('Chế độ dữ liệu mẫu không hỗ trợ tải tệp trực tiếp. Vui lòng dán đường dẫn URL.');
        }
        validateUploadFile(file, { maxBytes: STORAGE_LIMITS.MATERIALS_MAX_BYTES, label: 'tệp đề bài' });
      } catch (err) {
        fileMsg = err.message;
      }
    }
    const attUrlMsg = validateAsmAttachmentUrl(asmAttUrlEl?.value || '');
    const rubMsg = validateRubric();
    const selectedRubricSkill = getSelectedSkillMeta()[0];
    const rubricFocusTarget = selectedRubricSkill
      ? document.getElementById(`rub-${selectedRubricSkill.short}`)
      : document.getElementById('skill-chk-l');
    setFieldError(titleEl, titleErrEl, titleMsg);
    setFieldError(dueEl, dueErrEl, dueMsg);
    setFieldError(durEl, durErrEl, durMsg);
    setFieldError(violEl, violErrEl, violMsg);
    setFieldError(finalEl, finalErrEl, finalMsg);
    setFieldError(asmFileEl, asmFileErrEl, fileMsg);
    setFieldError(asmAttUrlEl, asmAttUrlErrEl, attUrlMsg);
    setFieldError(null, rubricErrEl, rubMsg);
    if (titleMsg || dueMsg || durMsg || violMsg || finalMsg || fileMsg || attUrlMsg || rubMsg) {
      (titleMsg
        ? titleEl
        : dueMsg
          ? dueEl
          : durMsg
            ? durEl
            : violMsg
              ? violEl
              : finalMsg
                ? finalEl
                : fileMsg
                  ? asmFileEl
                  : attUrlMsg
                    ? asmAttUrlEl
                    : rubricFocusTarget
      ).focus();
      return;
    }

    const submitBtn = assessForm.querySelector('button[type="submit"]');
    await withButtonBusy(submitBtn, file ? 'Đang tải...' : 'Đang lưu...', async () => {
      try {
        let attachmentUrl = pendingClearAttachment ? null : currentAttachmentUrl;
        const pastedUrl = (asmAttUrlEl?.value || '').trim();
        if (file) {
          const objectPath = buildMaterialStoragePath(selectedClassId, file.name);
          const uploaded = await ctx.container.supabaseClient.storageUpload('materials', objectPath, file, {
            contentType: file.type || undefined,
          });
          attachmentUrl = uploaded.authenticatedUrl;
        } else if (pastedUrl) {
          attachmentUrl = pastedUrl;
        } else if (currentAttachmentUrl && !parseSupabaseStorageUrl(currentAttachmentUrl)) {
          attachmentUrl = null;
        }

        const rubricJson = buildRubricJson();

        const payload = {
          classId: selectedClassId,
          title: titleEl.value,
          type: typeEl.value,
          dueAt: new Date(dueEl.value).toISOString(),
          durationMin: durEl.value ? Number(durEl.value) : null,
          maxViolations: Number(violEl.value),
          isProctored: procEl.checked,
          isFinalExam: finalEl.checked,
          description: document.getElementById('asm-desc').value,
          attachmentUrl,
          rubricJson,
        };

        if (isCreateMode) {
          const created = await ctx.container.services.assessmentService.createAssessment(ctx.currentUser, payload);
          isCreateMode = false;
          isEditMode = false;
          selectedAssessmentId = created.id;
          showToast('Đã tạo bài đánh giá và thông báo cho học viên.', 'success');
        } else {
          await ctx.container.services.assessmentService.updateAssessment(ctx.currentUser, selectedAssessmentId, payload);
          isEditMode = false;
          showToast('Đã cập nhật đề đánh giá.', 'success');
        }
        clearFieldErrors(getAssessErrorPairs());
        await renderList();
      } catch (err) {
        const msg = err.message || 'Không lưu được bài đánh giá.';
        if (/kỳ thi cuối kỳ|isFinalExam/i.test(msg)) {
          setFieldError(finalEl, finalErrEl, msg);
          finalEl.focus();
        } else if (/rubric|trọng số/i.test(msg)) {
          setFieldError(null, rubricErrEl, msg);
          document.getElementById(`rub-${getSelectedSkillMeta()[0]?.short ?? 'l'}`)?.focus();
        } else if (/thời lượng/i.test(msg)) {
          setFieldError(durEl, durErrEl, msg);
          durEl.focus();
        } else if (/vi phạm/i.test(msg)) {
          setFieldError(violEl, violErrEl, msg);
          violEl.focus();
        } else if (/hạn nộp/i.test(msg)) {
          setFieldError(dueEl, dueErrEl, msg);
          dueEl.focus();
        } else if (/tiêu đề/i.test(msg)) {
          setFieldError(titleEl, titleErrEl, msg);
          titleEl.focus();
        } else {
          showToast(msg, 'error');
        }
      }
    });
  });

  const delAsmBtn = document.getElementById('btn-del-asm');
  delAsmBtn?.addEventListener('click', async () => {
    await withButtonBusy(delAsmBtn, 'Đang xóa...', async () => {
      try {
        await ctx.container.services.assessmentService.deleteAssessment(ctx.currentUser, selectedAssessmentId);
        selectedAssessmentId = null;
        showToast('Đã xóa bài đánh giá.', 'warning');
        await renderList();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  await renderList();
}

runPageInit(init);
