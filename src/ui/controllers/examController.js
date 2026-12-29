import { getAssessmentSkillConfig, parseSkillSections, serializeSkillSections } from '../../domain/entities/Assessment.js';
import { AssessmentType, SubmissionStatus, UserRole, ViolationType } from '../../domain/enums/LmsEnums.js';
import {
  bootstrapProtectedPage,
  formatDateTimeVN,
  formatStatusLabel,
  runPageInit,
  withButtonBusy,
} from '../shared/appShell.js';
import { BrowserAudioRecorder } from '../shared/audioRecorder.js';
import {
  STORAGE_LIMITS,
  buildSubmissionStoragePath,
  extensionForAudioMime,
  getFileDisplayLabel,
  isAudioFileUrl,
  parseSupabaseStorageUrl,
  resolveDisplayFileUrl,
  toggleInlineFilePreview,
  validateUploadFile,
} from '../shared/storageHelper.js';
import { escapeHtml, showToast } from '../shared/toast.js';

let ctx = null;
let examState = null; // { assessment, submission, logs, violationCount }
let activeSection = 'general';
let currentSkillConfig = { splitBySkills: false, activeSkills: [] };
let draftParts = { listening: '', speaking: '', reading: '', writing: '', general: '' };
let speakingAudioUrl = null;
let speakingPreviewUrl = null;
let timerInterval = null;
let autoSaveInterval = null;
let remainingSec = 5400;
const recorder = new BrowserAudioRecorder();

function stopExamTimers() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  if (autoSaveInterval) {
    clearInterval(autoSaveInterval);
    autoSaveInterval = null;
  }
}

function serializeAnswers() {
  if (!currentSkillConfig.splitBySkills) {
    return draftParts.general || '';
  }
  return serializeSkillSections(currentSkillConfig.activeSkills, draftParts);
}

function hydrateAnswersFromSubmission(subContent, fileUrl) {
  draftParts = parseSkillSections(subContent, currentSkillConfig.activeSkills);
  speakingAudioUrl = fileUrl || null;
  speakingPreviewUrl = fileUrl && !parseSupabaseStorageUrl(fileUrl) ? fileUrl : null;
}

function renderSectionTabs() {
  const headingEl = document.getElementById('exam-structure-heading');
  const tabsHost = document.getElementById('section-tabs');
  if (!tabsHost) return;

  if (!currentSkillConfig.splitBySkills) {
    if (headingEl) headingEl.textContent = 'Cấu trúc bài làm';
    activeSection = 'general';
    tabsHost.innerHTML = `<button type="button" data-sec="general" class="w-full text-left px-3 py-2 rounded border font-label text-label-lg">1. Nội dung bài làm</button>`;
  } else {
    const skills = currentSkillConfig.activeSkills;
    if (headingEl) headingEl.textContent = `Cấu trúc theo kỹ năng (${skills.length})`;
    if (!skills.some((s) => s.key === activeSection)) {
      activeSection = skills[0].key;
    }
    tabsHost.innerHTML = skills
      .map((s, idx) => {
        const suffix = s.key === 'speaking' ? ' · Thu âm' : '';
        return `<button type="button" data-sec="${escapeHtml(s.key)}" class="w-full text-left px-3 py-2 rounded border font-label text-label-lg">${idx + 1}. ${escapeHtml(s.label)} (${s.weight}%)${suffix}</button>`;
      })
      .join('');
  }

  tabsHost.querySelectorAll('[data-sec]').forEach((btn) => {
    btn.addEventListener('click', () => {
      saveProgressSilent();
      activeSection = btn.dataset.sec;
      renderSectionWorkspace();
    });
  });
}

async function refreshSpeakingPreviewUrl() {
  if (!speakingAudioUrl) {
    speakingPreviewUrl = null;
    return;
  }
  try {
    speakingPreviewUrl = await resolveDisplayFileUrl(ctx.container, speakingAudioUrl);
  } catch {
    speakingPreviewUrl = null;
  }
}

async function uploadSpeakingBlob(blob, fileNameHint = null) {
  if (!ctx.container.supabaseClient?.storageUpload) {
    return null;
  }
  validateUploadFile(blob, { maxBytes: STORAGE_LIMITS.SUBMISSIONS_MAX_BYTES, label: 'bản ghi âm Speaking' });
  const cleanMime = String(blob.type || 'audio/webm').split(';')[0].trim() || 'audio/webm';
  const name = fileNameHint || `speaking.${extensionForAudioMime(cleanMime)}`;
  const objectPath = buildSubmissionStoragePath(examState.assessment.classId, ctx.currentUser.id, name);
  const uploaded = await ctx.container.supabaseClient.storageUpload('submissions', objectPath, blob, {
    contentType: cleanMime,
  });
  return uploaded.authenticatedUrl;
}

function startCountdown() {
  if (timerInterval) clearInterval(timerInterval);
  const clockEl = document.getElementById('countdown-clock');
  const tick = () => {
    const hh = String(Math.floor(remainingSec / 3600)).padStart(2, '0');
    const mm = String(Math.floor((remainingSec % 3600) / 60)).padStart(2, '0');
    const ss = String(remainingSec % 60).padStart(2, '0');
    if (clockEl) clockEl.textContent = `${hh}:${mm}:${ss}`;
    if (remainingSec <= 0) {
      clearInterval(timerInterval);
      if (examState?.submission?.status === SubmissionStatus.IN_PROGRESS) {
        submitCurrentExam(true);
      }
      return;
    }
    remainingSec -= 1;
  };
  tick();
  timerInterval = setInterval(tick, 1000);
}

function renderExamLogs() {
  const { assessment, violationCount, logs } = examState;
  const counterEl = document.getElementById('violation-counter');
  counterEl.textContent = `Rời tab: ${violationCount} / ${assessment.maxViolations} (Quá ${assessment.maxViolations} tự nộp)`;

  const logHost = document.getElementById('violation-log-list');
  if (logs.length === 0) {
    logHost.innerHTML = `<div class="p-3 rounded bg-light-surface-container-low text-body-md text-light-on-surface-variant">Chưa phát hiện rời tab nào.</div>`;
    return;
  }
  logHost.innerHTML = logs
    .map(
      (v) => `
      <div class="rounded bg-light-surface-container-low border border-light-outline-variant p-2.5 flex flex-col gap-0.5">
        <span class="font-label text-label-sm text-light-error">${escapeHtml(v.violationType)} · ${formatDateTimeVN(v.occurredAt)}</span>
        <span class="font-body text-body-md text-light-on-surface-variant">${escapeHtml(v.detail)}</span>
      </div>
    `
    )
    .join('');
}

function renderSectionWorkspace() {
  document.querySelectorAll('#section-tabs [data-sec]').forEach((btn) => {
    const isAct = btn.dataset.sec === activeSection;
    btn.className = isAct
      ? 'w-full text-left px-3 py-2 rounded border bg-light-surface-container-low border-light-primary font-label text-label-lg text-light-primary'
      : 'w-full text-left px-3 py-2 rounded border bg-light-surface-container-lowest border-light-outline-variant font-label text-label-lg text-light-on-surface-variant hover:bg-light-surface-container-low';
  });

  const sub = examState.submission;
  const isLocked = sub.status !== SubmissionStatus.IN_PROGRESS;
  const ws = document.getElementById('exam-workspace');

  if (isLocked) {
    ws.innerHTML = `
      <div class="rounded bg-light-secondary-container text-light-on-secondary-container p-4 sm:p-gutter-lg flex flex-col gap-2">
        <h2 class="font-headline text-headline-md">Phiên làm bài đã kết thúc (${escapeHtml(formatStatusLabel(sub.status))})</h2>
        <p class="font-body text-body-md">Thời điểm nộp: ${formatDateTimeVN(sub.submittedAt)} · Tệp Speaking: ${speakingAudioUrl ? 'Đã đính kèm âm thanh' : 'Không có'}</p>
        ${speakingPreviewUrl ? `<audio controls src="${escapeHtml(speakingPreviewUrl)}" class="w-full mt-2"></audio>` : ''}
        <div class="mt-2">
          <a href="f1.4.4-grading.html" class="inline-flex px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-lg">Xem kết quả &amp; Điểm thi</a>
        </div>
      </div>
    `;
    return;
  }

  const isMockMode = ctx.container.dataSourceMode === 'mock';
  let bodyHtml = '';
  if (activeSection === 'general') {
    bodyHtml = `
      <header class="flex flex-wrap items-center justify-between gap-2 pb-gutter-md border-b border-light-outline-variant">
        <h2 class="font-headline text-headline-md">Nội dung bài làm</h2>
        <span class="font-mono text-mono-md text-light-secondary">Tự động lưu 15s</span>
      </header>
      <label class="flex flex-col gap-1">
        <span class="font-label text-label-lg">Bài làm của bạn</span>
        <textarea id="general-text" rows="10" placeholder="Nhập toàn bộ nội dung bài làm theo yêu cầu đề bài phía trên..." class="w-full rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-body text-body-md">${escapeHtml(draftParts.general)}</textarea>
      </label>
      <label class="flex flex-col gap-1">
        <span class="font-label text-label-sm text-light-on-surface-variant">Hoặc đính kèm tệp âm thanh / bài làm từ thiết bị (tối đa 15 MB):</span>
        <input id="exam-speaking-file" type="file" accept=".pdf,audio/*,image/png,image/jpeg,image/webp" class="w-full rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-1.5 font-body text-body-md">
      </label>
      ${
        speakingAudioUrl
          ? `<div class="rounded border border-light-outline-variant p-gutter-md flex flex-col gap-2">
               <span class="font-label text-label-sm text-light-primary">Tệp đính kèm: ${escapeHtml(getFileDisplayLabel(speakingAudioUrl))}</span>
               ${
                 speakingPreviewUrl && isAudioFileUrl(speakingAudioUrl)
                   ? `<audio controls src="${escapeHtml(speakingPreviewUrl)}" class="w-full"></audio>`
                   : ''
               }
             </div>`
          : ''
      }
    `;
  } else if (activeSection === 'reading') {
    bodyHtml = `
      <header class="flex flex-wrap items-center justify-between gap-2 pb-gutter-md border-b border-light-outline-variant">
        <h2 class="font-headline text-headline-md">Reading</h2>
        <span class="font-mono text-mono-md text-light-secondary">Tự động lưu 15s</span>
      </header>
      <label class="flex flex-col gap-1">
        <span class="font-label text-label-lg">Bài làm / đáp án phần Reading</span>
        <textarea id="reading-text" rows="8" placeholder="Nhập đáp án hoặc bài làm phần Reading theo yêu cầu đề bài phía trên..." class="w-full rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-body text-body-md">${escapeHtml(draftParts.reading)}</textarea>
      </label>
    `;
  } else if (activeSection === 'listening') {
    bodyHtml = `
      <header class="flex flex-wrap items-center justify-between gap-2 pb-gutter-md border-b border-light-outline-variant">
        <h2 class="font-headline text-headline-md">Listening</h2>
        <span class="font-mono text-mono-md text-light-secondary">Tự động lưu 15s</span>
      </header>
      <label class="flex flex-col gap-1">
        <span class="font-label text-label-lg">Bài làm / đáp án phần Listening</span>
        <textarea id="listening-text" rows="8" placeholder="Nhập đáp án hoặc bài làm phần Listening theo yêu cầu đề bài / tệp audio phía trên..." class="w-full rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-body text-body-md">${escapeHtml(draftParts.listening)}</textarea>
      </label>
    `;
  } else if (activeSection === 'writing') {
    bodyHtml = `
      <header class="flex flex-wrap items-center justify-between gap-2 pb-gutter-md border-b border-light-outline-variant">
        <h2 class="font-headline text-headline-md">Writing</h2>
        <span class="font-mono text-mono-md text-light-secondary">Tự động lưu 15s</span>
      </header>
      <label class="flex flex-col gap-1">
        <span class="font-label text-label-lg">Bài viết học thuật của bạn</span>
        <textarea id="writing-text" rows="8" placeholder="Nhập bài viết phần Writing theo yêu cầu đề bài phía trên..." class="w-full rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-body text-body-md">${escapeHtml(draftParts.writing)}</textarea>
      </label>
    `;
  } else {
    bodyHtml = `
      <header class="flex flex-wrap items-center justify-between gap-2 pb-gutter-md border-b border-light-outline-variant">
        <h2 class="font-headline text-headline-md">Speaking — thu âm micro trực tiếp</h2>
        <span id="rec-status-badge" class="font-mono text-mono-md text-light-primary">${recorder.isRecording ? 'Đang thu âm...' : speakingAudioUrl ? 'Đã lưu bài nói' : 'Sẵn sàng thu âm'}</span>
      </header>
      <label class="flex flex-col gap-1">
        <span class="font-label text-label-sm">Dàn ý / ghi chú Speaking (tùy chọn)</span>
        <textarea id="speaking-text" rows="3" placeholder="Ghi chú ngắn phần trình bày của bạn (nếu cần)..." class="w-full rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-body text-body-md">${escapeHtml(draftParts.speaking)}</textarea>
      </label>
      <div class="flex flex-wrap items-center gap-gutter-sm">
        <button id="btn-rec-start" type="button" ${recorder.isRecording ? 'disabled' : ''} class="inline-flex items-center gap-2 px-gutter-md py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-lg disabled:opacity-40">
          <span class="material-symbols-outlined text-[18px]" aria-hidden="true">mic</span>
          <span>Bắt đầu thu âm Micro</span>
        </button>
        <button id="btn-rec-stop" type="button" ${!recorder.isRecording ? 'disabled' : ''} class="inline-flex items-center gap-2 px-gutter-md py-2 rounded bg-light-error-container text-light-on-error-container font-label text-label-lg disabled:opacity-40">
          <span class="material-symbols-outlined text-[18px]" aria-hidden="true">stop_circle</span>
          <span>Dừng &amp; Lưu bản ghi</span>
        </button>
        ${
          isMockMode
            ? `<button id="btn-rec-demo" type="button" class="inline-flex items-center gap-2 px-gutter-md py-2 rounded bg-light-surface-container-lowest border border-light-outline-variant hover:bg-light-surface-container-low font-label text-label-lg">
                 <span class="material-symbols-outlined text-[18px]" aria-hidden="true">graphic_eq</span>
                 <span>Tạo âm thanh mẫu</span>
               </button>`
            : ''
        }
      </div>
      <label class="flex flex-col gap-1">
        <span class="font-label text-label-sm text-light-on-surface-variant">Hoặc tải tệp âm thanh Speaking từ thiết bị (tối đa 15 MB):</span>
        <input id="exam-speaking-file" type="file" accept="audio/*" class="w-full rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-1.5 font-body text-body-md">
      </label>
      ${
        speakingAudioUrl
          ? `<div class="rounded border border-light-outline-variant p-gutter-md flex flex-col gap-2">
               <span class="font-label text-label-sm text-light-primary">Bản ghi Speaking đính kèm: ${escapeHtml(getFileDisplayLabel(speakingAudioUrl))}</span>
               ${
                 speakingPreviewUrl
                   ? `<audio controls src="${escapeHtml(speakingPreviewUrl)}" class="w-full"></audio>`
                   : `<span class="font-body text-body-md text-light-on-surface-variant">Đang chuẩn bị phát âm thanh...</span>`
               }
             </div>`
          : ''
      }
    `;
  }

  ws.innerHTML = bodyHtml;

  ws.querySelector('#general-text')?.addEventListener('input', (e) => {
    draftParts.general = e.target.value;
  });
  ws.querySelector('#reading-text')?.addEventListener('input', (e) => {
    draftParts.reading = e.target.value;
  });
  ws.querySelector('#listening-text')?.addEventListener('input', (e) => {
    draftParts.listening = e.target.value;
  });
  ws.querySelector('#writing-text')?.addEventListener('input', (e) => {
    draftParts.writing = e.target.value;
  });
  ws.querySelector('#speaking-text')?.addEventListener('input', (e) => {
    draftParts.speaking = e.target.value;
  });

  ws.querySelector('#btn-rec-start')?.addEventListener('click', async () => {
    try {
      await recorder.start();
      showToast('Đang thu âm trực tiếp từ Micro trình duyệt...', 'info');
      renderSectionWorkspace();
    } catch (err) {
      showToast(`Không mở được Micro (${err.message}). Bạn có thể dùng nút "Tạo mẫu âm thanh Demo".`, 'warning');
    }
  });

  ws.querySelector('#btn-rec-stop')?.addEventListener('click', async () => {
    try {
      if (ctx.container.supabaseClient?.storageUpload) {
        const blob = await recorder.stopAndGetBlob();
        showToast('Đang tải bản ghi âm Speaking lên Supabase Storage...', 'info');
        speakingAudioUrl = await uploadSpeakingBlob(blob);
        await refreshSpeakingPreviewUrl();
      } else {
        speakingAudioUrl = await recorder.stopAndEncodeBase64();
        speakingPreviewUrl = speakingAudioUrl;
      }
      saveProgressSilent();
      showToast('Đã lưu bản ghi âm Speaking vào bài thi.', 'success');
      renderSectionWorkspace();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  ws.querySelector('#btn-rec-demo')?.addEventListener('click', async () => {
    try {
      if (ctx.container.supabaseClient?.storageUpload) {
        const blob = BrowserAudioRecorder.createSynthesizedDemoAudioBlob();
        showToast('Đang tải mẫu âm thanh WAV lên Supabase Storage...', 'info');
        speakingAudioUrl = await uploadSpeakingBlob(blob, 'speaking-demo.wav');
        await refreshSpeakingPreviewUrl();
      } else {
        speakingAudioUrl = BrowserAudioRecorder.createSynthesizedDemoAudioUrl();
        speakingPreviewUrl = speakingAudioUrl;
      }
      saveProgressSilent();
      showToast('Đã lưu bản ghi âm WAV mẫu.', 'success');
      renderSectionWorkspace();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  ws.querySelector('#exam-speaking-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      if (!ctx.container.supabaseClient?.storageUpload) {
        throw new Error('Chế độ dữ liệu mẫu không hỗ trợ tải tệp trực tiếp.');
      }
      showToast(`Đang tải "${file.name}"...`, 'info');
      speakingAudioUrl = await uploadSpeakingBlob(file, file.name);
      await refreshSpeakingPreviewUrl();
      saveProgressSilent();
      showToast('Đã tải tệp âm thanh Speaking vào bài thi.', 'success');
      renderSectionWorkspace();
    } catch (err) {
      showToast(err.message, 'error');
      e.target.value = '';
    }
  });
}

async function saveProgressSilent() {
  if (!examState || examState.submission.status !== SubmissionStatus.IN_PROGRESS) return;
  try {
    examState.submission = await ctx.container.services.assessmentService.autosaveExamProgress(ctx.currentUser, {
      submissionId: examState.submission.id,
      content: serializeAnswers(),
      fileUrl: speakingAudioUrl,
    });
  } catch {
    // Bỏ qua lỗi autosave nếu phiên vừa tự nộp
  }
}

async function submitCurrentExam(autoSubmit = false) {
  if (!examState) return;
  const submitBtn = document.getElementById('btn-submit-exam');
  await withButtonBusy(autoSubmit ? null : submitBtn, 'Đang nộp...', async () => {
    try {
      examState.submission = await ctx.container.services.assessmentService.submitExamSession(ctx.currentUser, {
        submissionId: examState.submission.id,
        content: serializeAnswers(),
        fileUrl: speakingAudioUrl,
        autoSubmit,
      });
      stopExamTimers();
      showToast(autoSubmit ? 'Đã tự động nộp bài thi!' : 'Đã nộp bài thi trực tuyến.', 'success');
      renderSectionWorkspace();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

async function triggerViolation(type, detail) {
  if (!examState || examState.submission.status !== SubmissionStatus.IN_PROGRESS) return;
  const res = await ctx.container.services.assessmentService.recordExamViolation(ctx.currentUser, {
    submissionId: examState.submission.id,
    violationType: type,
    detail,
  });
  examState.submission = res.submission;
  if (res.log) examState.logs.push(res.log);
  examState.violationCount = res.violationCount;
  renderExamLogs();
  if (res.autoSubmitted) {
    stopExamTimers();
    showToast(`Vượt ngưỡng ${res.maxViolations} lần vi phạm — Hệ thống đã tự động nộp bài!`, 'error');
    renderSectionWorkspace();
  } else {
    showToast(`Cảnh báo rời phòng thi lần ${res.violationCount}/${res.maxViolations}.`, 'warning');
  }
}

async function loadExam(assessmentId) {
  stopExamTimers();
  examState = await ctx.container.services.assessmentService.startExamSession(ctx.currentUser, assessmentId);
  document.getElementById('exam-header-title').textContent = examState.assessment.title;
  document.getElementById('exam-header-sub').textContent = `Thí sinh: ${ctx.currentUser.fullName} · Thời lượng ${examState.assessment.durationMin} phút`;
  const promptCard = document.getElementById('exam-prompt-card');
  const promptDesc = document.getElementById('exam-prompt-desc');
  const promptFileLabel = document.getElementById('exam-prompt-file-label');
  const promptOpenBtn = document.getElementById('btn-open-exam-prompt');
  const promptPreviewHost = document.getElementById('exam-prompt-preview');
  if (promptPreviewHost) {
    promptPreviewHost.replaceChildren();
    promptPreviewHost.classList.add('hidden');
    delete promptPreviewHost.dataset.previewUrl;
  }
  const descText = examState.assessment.description || '';
  const attUrl = examState.assessment.attachmentUrl || '';
  if (promptCard && (descText || attUrl)) {
    promptCard.classList.remove('hidden');
    if (promptDesc) {
      promptDesc.textContent = descText || 'Xem tệp đề bài đính kèm bên dưới.';
    }
    if (promptFileLabel) {
      promptFileLabel.textContent = attUrl ? `Tệp đề bài: ${getFileDisplayLabel(attUrl)}` : '';
      promptFileLabel.classList.toggle('hidden', !attUrl);
    }
    if (promptOpenBtn) {
      promptOpenBtn.textContent = 'Xem tệp đề bài';
      promptOpenBtn.classList.toggle('hidden', !attUrl);
      promptOpenBtn.onclick = async () => {
        try {
          await toggleInlineFilePreview(ctx.container, {
            hostEl: promptPreviewHost,
            fileUrl: attUrl,
            buttonEl: promptOpenBtn,
            openLabel: 'Xem tệp đề bài',
            closeLabel: 'Ẩn tệp đề bài',
            allowExternalTabFallback: false,
            proctorNote: 'Hiển thị trực tiếp ngay trong phòng thi để tránh rời tab giám sát.',
          });
        } catch (err) {
          showToast(err.message || 'Không mở được tệp đề bài.', 'error');
        }
      };
    }
  } else {
    promptCard?.classList.add('hidden');
  }
  remainingSec = (examState.assessment.durationMin || 60) * 60;
  currentSkillConfig = getAssessmentSkillConfig(examState.assessment);
  hydrateAnswersFromSubmission(examState.submission.content, examState.submission.fileUrl);
  await refreshSpeakingPreviewUrl();
  renderExamLogs();
  renderSectionTabs();
  renderSectionWorkspace();
  if (examState.submission.status === SubmissionStatus.IN_PROGRESS) {
    startCountdown();
    autoSaveInterval = setInterval(saveProgressSilent, (ctx.container.config.exam?.autoSaveIntervalSec ?? 15) * 1000);
  } else {
    document.getElementById('countdown-clock').textContent = '00:00:00';
  }
}

async function init() {
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'exam',
    allowedRoles: [UserRole.STUDENT],
    minimalHeader: true,
  });
  if (!ctx) return;

  const isMockMode = ctx.container.dataSourceMode === 'mock';
  document.getElementById('btn-sim-violation')?.classList.toggle('hidden', !isMockMode);

  window.addEventListener('beforeunload', () => stopExamTimers(), { once: true });

  const exams = await ctx.container.services.assessmentService.listStudentAssessments(ctx.currentUser, {
    type: AssessmentType.QUIZ_EXAM,
  });
  const select = document.getElementById('exam-selector');
  if (exams.length === 0) {
    select.innerHTML = `<option value="">Chưa có đề kiểm tra</option>`;
    document.getElementById('exam-workspace').innerHTML = `<div class="p-6 text-light-on-surface-variant">Bạn chưa có đề thi trực tuyến nào.</div>`;
    return;
  }

  select.innerHTML = exams
    .map((x) => `<option value="${escapeHtml(x.assessment.id)}">${escapeHtml(x.classCode)} · ${escapeHtml(x.assessment.title)}</option>`)
    .join('');

  select.addEventListener('change', () => loadExam(select.value));

  document.getElementById('btn-submit-exam')?.addEventListener('click', () => submitCurrentExam(false));
  document.getElementById('btn-sim-violation')?.addEventListener('click', () =>
    triggerViolation(ViolationType.TAB_SWITCH, 'Thí sinh chuyển sang tab khác hoặc rời khỏi cửa sổ thi.')
  );
  document.getElementById('btn-fullscreen')?.addEventListener('click', () => {
    document.documentElement.requestFullscreen?.().catch(() => {});
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      triggerViolation(ViolationType.TAB_SWITCH, 'Phát hiện ẩn tab trình duyệt.');
    }
  });

  await loadExam(exams[0].assessment.id);
}

runPageInit(init);
