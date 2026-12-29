import { getAssessmentSkillConfig } from '../../domain/entities/Assessment.js';
import { UserRole } from '../../domain/enums/LmsEnums.js';
import {
  bootstrapProtectedPage,
  formatDateTimeVN,
  formatStatusLabel,
  isTypingInForm,
  matchesRealtimeTables,
  runPageInit,
  setFieldError,
  withButtonBusy,
} from '../shared/appShell.js';
import {
  getFileDisplayLabel,
  isAudioFileUrl,
  openDisplayFileInNewTab,
  parseSupabaseStorageUrl,
  resolveDisplayFileUrl,
} from '../shared/storageHelper.js';
import { escapeHtml, showToast } from '../shared/toast.js';

let ctx = null;
let selectedSubId = null;

async function renderGradingList() {
  const assessmentId = document.getElementById('filter-assessment').value;
  const items = await ctx.container.services.assessmentService.listSubmissionsForGrading(ctx.currentUser, { assessmentId });

  const listHost = document.getElementById('sub-list');
  if (items.length === 0) {
    listHost.innerHTML = `<div class="p-6 rounded border border-light-outline-variant text-center text-light-on-surface-variant">Chưa có bài nộp nào.</div>`;
    document.getElementById('grading-detail').innerHTML = `<div class="text-light-on-surface-variant">Chưa có dữ liệu chấm điểm.</div>`;
    return;
  }

  if (!selectedSubId || !items.some((x) => x.submission.id === selectedSubId)) {
    selectedSubId = items[0].submission.id;
  }

  listHost.innerHTML = items
    .map((item) => {
      const selected = item.submission.id === selectedSubId;
      const graded = Boolean(item.result);
      const badgeCls = graded
        ? 'bg-light-secondary-container text-light-on-secondary-container'
        : 'bg-light-surface-container-high text-light-on-surface-variant';
      return `
        <button type="button" data-sub-id="${escapeHtml(item.submission.id)}" class="w-full text-left rounded p-gutter-md border flex flex-col gap-1 transition-colors ${
        selected ? 'bg-light-surface-container-low border-light-primary' : 'bg-light-surface-container-lowest border-light-outline-variant hover:bg-light-surface-container-low'
      }">
          <div class="flex items-center justify-between gap-2 w-full">
            <span class="px-2 py-0.5 rounded-sm font-label text-label-sm ${badgeCls}">${graded ? 'Đã chấm' : escapeHtml(formatStatusLabel(item.submission.status))}</span>
            <span class="font-mono text-mono-md ${item.violationCount > 0 ? 'text-light-error' : 'text-light-secondary'} tabular-nums">${item.violationCount} rời tab</span>
          </div>
          <h3 class="font-title text-title-md text-light-on-surface">${escapeHtml(item.studentName)}</h3>
          <p class="font-body text-body-md text-light-on-surface-variant">${escapeHtml(item.assessment.title)} · ${graded ? `Overall: ${item.result.averageScore} (sửa ${item.result.revisionCount} lần)` : `Nộp ${formatDateTimeVN(item.submission.submittedAt)}`}</p>
        </button>
      `;
    })
    .join('');

  listHost.querySelectorAll('[data-sub-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedSubId = btn.dataset.subId;
      renderGradingList();
    });
  });

  const active = items.find((x) => x.submission.id === selectedSubId);
  renderDetail(active);
}

function renderDetail(item) {
  const host = document.getElementById('grading-detail');
  const isTeacher = ctx.currentUser.role === UserRole.TEACHER;
  const sub = item.submission;
  const res = item.result;
  const skillConfig = getAssessmentSkillConfig(item.assessment);
  const canGradeSkill = (skillKey) =>
    !skillConfig.splitBySkills || skillConfig.activeSkills.some((skill) => skill.key === skillKey);

  const isPrivateStorage = Boolean(parseSupabaseStorageUrl(sub.fileUrl));
  const audioHtml = isAudioFileUrl(sub.fileUrl)
    ? `<div class="rounded bg-light-surface-container-low border border-light-outline-variant p-gutter-md flex flex-col gap-1">
         <span class="font-label text-label-sm text-light-primary">Bản thu âm Speaking của thí sinh</span>
         <audio id="grading-audio-player" controls ${!isPrivateStorage ? `src="${escapeHtml(sub.fileUrl)}"` : ''} class="w-full mt-1"></audio>
         <span id="grading-audio-status" class="font-label text-label-sm text-light-on-surface-variant">${isPrivateStorage ? 'Đang tải liên kết phát an toàn...' : ''}</span>
       </div>`
    : sub.fileUrl
      ? `<div class="flex flex-wrap items-center gap-2 text-body-md">
           <span>Tệp đính kèm: <span class="font-mono">${escapeHtml(getFileDisplayLabel(sub.fileUrl))}</span></span>
           <button id="btn-open-sub-file" type="button" class="px-3 py-1.5 rounded bg-light-surface-container-lowest border border-light-outline-variant text-light-primary font-label text-label-sm hover:bg-light-surface-container">Mở tệp</button>
         </div>`
      : '';

  const logsHtml =
    item.violationLogs.length > 0
      ? `<div class="rounded bg-light-error-container/40 border border-light-outline-variant p-gutter-md flex flex-col gap-1">
           <span class="font-label text-label-sm text-light-error">Nhật ký rời tab (${item.violationLogs.length} sự kiện):</span>
           ${item.violationLogs.map((v) => `<span class="font-body text-body-md">• ${formatDateTimeVN(v.occurredAt)}: ${escapeHtml(v.detail)}</span>`).join('')}
         </div>`
      : '';

  host.innerHTML = `
    <header class="flex flex-wrap items-start justify-between gap-2 pb-gutter-md border-b border-light-outline-variant">
      <div>
        <span class="font-label text-label-sm text-light-on-surface-variant">PHIẾU KẾT QUẢ · ${escapeHtml(item.classCode)}</span>
        <h2 class="font-headline text-headline-md text-light-on-surface mt-1">${escapeHtml(item.studentName)} — ${escapeHtml(item.assessment.title)}</h2>
      </div>
      <span class="px-2 py-1 rounded-sm bg-light-surface-container-high font-mono text-mono-md tabular-nums">Lần cập nhật: ${res?.revisionCount ?? 0}</span>
    </header>

    <div class="rounded bg-light-surface-container-low border border-light-outline-variant p-gutter-md flex flex-col gap-2">
      <span class="font-label text-label-sm text-light-on-surface-variant">Nội dung bài làm:</span>
      <p class="font-body text-body-md text-light-on-surface whitespace-pre-wrap">${escapeHtml(sub.content || '(Trống)')}</p>
      ${audioHtml}
    </div>

    ${logsHtml}

    <form id="grading-form" novalidate class="flex flex-col gap-gutter-md">
      ${(() => {
        const labelSuffix = (k) => {
          if (!skillConfig.splitBySkills) return '';
          const w = Number(item.assessment.rubricJson?.[k] ?? 0);
          return w > 0 ? ` (${w}%)` : ' (0%)';
        };
        const helper = skillConfig.splitBySkills
          ? ''
          : `<span class="font-label text-label-sm text-light-on-surface-variant">Bài không chia trọng số cố định — chỉ cần nhập điểm các kỹ năng muốn chấm.</span>`;
        return `
      <div class="flex flex-col gap-1">
        ${helper}
        <div class="grid grid-cols-2 md:grid-cols-4 gap-gutter-md">
          <label class="flex flex-col gap-1">
            <span class="font-label text-label-lg">Listening${labelSuffix('listening')}</span>
            <input id="score-l" type="number" step="0.5" min="0" max="10" ${!isTeacher || !canGradeSkill('listening') ? 'disabled' : ''} value="${res?.listeningScore ?? ''}" aria-describedby="err-score-l" class="rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-mono text-mono-md disabled:bg-light-surface-container-low">
            <span id="err-score-l" role="alert" class="hidden font-label text-label-sm text-light-error"></span>
          </label>
          <label class="flex flex-col gap-1">
            <span class="font-label text-label-lg">Speaking${labelSuffix('speaking')}</span>
            <input id="score-s" type="number" step="0.5" min="0" max="10" ${!isTeacher || !canGradeSkill('speaking') ? 'disabled' : ''} value="${res?.speakingScore ?? ''}" aria-describedby="err-score-s" class="rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-mono text-mono-md disabled:bg-light-surface-container-low">
            <span id="err-score-s" role="alert" class="hidden font-label text-label-sm text-light-error"></span>
          </label>
          <label class="flex flex-col gap-1">
            <span class="font-label text-label-lg">Reading${labelSuffix('reading')}</span>
            <input id="score-r" type="number" step="0.5" min="0" max="10" ${!isTeacher || !canGradeSkill('reading') ? 'disabled' : ''} value="${res?.readingScore ?? ''}" aria-describedby="err-score-r" class="rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-mono text-mono-md disabled:bg-light-surface-container-low">
            <span id="err-score-r" role="alert" class="hidden font-label text-label-sm text-light-error"></span>
          </label>
          <label class="flex flex-col gap-1">
            <span class="font-label text-label-lg">Writing${labelSuffix('writing')}</span>
            <input id="score-w" type="number" step="0.5" min="0" max="10" ${!isTeacher || !canGradeSkill('writing') ? 'disabled' : ''} value="${res?.writingScore ?? ''}" aria-describedby="err-score-w" class="rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-mono text-mono-md disabled:bg-light-surface-container-low">
            <span id="err-score-w" role="alert" class="hidden font-label text-label-sm text-light-error"></span>
          </label>
        </div>
        <span id="err-grade-scores" role="alert" class="hidden font-label text-label-sm text-light-error"></span>
      </div>`;
      })()}

      <label class="flex flex-col gap-1">
        <span class="font-label text-label-lg">Nhận xét chi tiết</span>
        <textarea id="grade-feedback" rows="3" ${!isTeacher ? 'disabled' : ''} class="rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-body text-body-md disabled:bg-light-surface-container-low">${escapeHtml(res?.feedback || '')}</textarea>
      </label>

      <footer class="pt-gutter-md border-t border-light-outline-variant flex flex-wrap items-center justify-between gap-2">
        <span class="font-mono text-mono-md text-light-primary tabular-nums">Overall: ${res ? res.averageScore : 'Chưa chấm'}</span>
        ${
          isTeacher
            ? `<button type="submit" class="px-gutter-lg py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-lg">${res ? 'Cập nhật điểm & Gửi thông báo' : 'Lưu điểm & Trả kết quả'}</button>`
            : `<a href="f1.4.5-discussions.html" class="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary font-label text-label-lg">Đặt câu hỏi giải đáp</a>`
        }
      </footer>
    </form>
  `;

  if (isPrivateStorage && isAudioFileUrl(sub.fileUrl)) {
    const activeSubId = sub.id;
    resolveDisplayFileUrl(ctx.container, sub.fileUrl)
      .then((signedUrl) => {
        if (selectedSubId !== activeSubId) return;
        const player = document.getElementById('grading-audio-player');
        const status = document.getElementById('grading-audio-status');
        if (player) player.src = signedUrl;
        if (status) status.textContent = '';
      })
      .catch((err) => {
        if (selectedSubId !== activeSubId) return;
        const status = document.getElementById('grading-audio-status');
        if (status) status.textContent = `Không tải được âm thanh: ${err.message}`;
      });
  }

  document.getElementById('btn-open-sub-file')?.addEventListener('click', async () => {
    try {
      await openDisplayFileInNewTab(ctx.container, sub.fileUrl);
    } catch (err) {
      showToast(err.message || 'Không mở được tệp bài nộp.', 'error');
    }
  });

  const scoreFields = [
    [document.getElementById('score-l'), document.getElementById('err-score-l')],
    [document.getElementById('score-s'), document.getElementById('err-score-s')],
    [document.getElementById('score-r'), document.getElementById('err-score-r')],
    [document.getElementById('score-w'), document.getElementById('err-score-w')],
  ];
  const gradeScoresErrEl = document.getElementById('err-grade-scores');
  const validateSkillScore = (val) => {
    const raw = String(val ?? '').trim();
    if (!raw) return '';
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 10) return 'Điểm phải từ 0.0 – 10.0.';
    return '';
  };
  scoreFields.forEach(([inputEl, errEl]) => {
    inputEl?.addEventListener('input', () => {
      setFieldError(inputEl, errEl, validateSkillScore(inputEl.value));
      if (scoreFields.some(([el]) => el && el.value.trim() !== '')) {
        setFieldError(null, gradeScoresErrEl, '');
      }
    });
  });

  const gradingForm = document.getElementById('grading-form');
  gradingForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    let firstInvalid = null;
    let hasAny = false;
    const enabledScoreFields = scoreFields.filter(([inputEl]) => inputEl && !inputEl.disabled);
    scoreFields.forEach(([inputEl, errEl]) => {
      if (!inputEl || inputEl.disabled) return;
      if (inputEl.value.trim() !== '') hasAny = true;
      const msg = validateSkillScore(inputEl.value);
      setFieldError(inputEl, errEl, msg);
      if (msg && !firstInvalid) firstInvalid = inputEl;
    });
    if (!hasAny) {
      setFieldError(null, gradeScoresErrEl, 'Cần nhập điểm cho ít nhất 1 kỹ năng.');
      if (!firstInvalid) firstInvalid = enabledScoreFields[0]?.[0] ?? null;
    } else {
      setFieldError(null, gradeScoresErrEl, '');
    }
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    const parseOpt = (id) => {
      const inputEl = document.getElementById(id);
      if (!inputEl || inputEl.disabled) return null;
      const val = inputEl.value;
      return val === '' ? null : Number(val);
    };
    const submitBtn = gradingForm.querySelector('button[type="submit"]');
    await withButtonBusy(submitBtn, 'Đang lưu điểm...', async () => {
      try {
        await ctx.container.services.assessmentService.gradeSubmission(ctx.currentUser, {
          submissionId: sub.id,
          listeningScore: parseOpt('score-l'),
          speakingScore: parseOpt('score-s'),
          readingScore: parseOpt('score-r'),
          writingScore: parseOpt('score-w'),
          feedback: document.getElementById('grade-feedback').value,
        });
        showToast('Đã lưu điểm và gửi thông báo tới học viên.', 'success');
        await renderGradingList();
      } catch (err) {
        const msg = err.message || 'Không lưu được điểm.';
        if (/kỹ năng|điểm/i.test(msg)) {
          setFieldError(null, gradeScoresErrEl, msg);
          enabledScoreFields[0]?.[0]?.focus();
        } else {
          showToast(msg, 'error');
        }
      }
    });
  });
}

async function init() {
  const gradeRtTables = ['assessments', 'submissions', 'assessment_results'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'grading',
    allowedRoles: [UserRole.TEACHER, UserRole.STUDENT],
    realtimeTables: ['notifications', 'result_discussions', ...gradeRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, gradeRtTables)) return;
      if (isTypingInForm()) return;
      await renderGradingList();
    },
  });
  if (!ctx) return;

  const assessments = await ctx.container.services.assessmentService.listAssessments(ctx.currentUser);
  const filter = document.getElementById('filter-assessment');
  filter.innerHTML = `<option value="">Tất cả đề / bài tập</option>${assessments
    .map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.classCode)} · ${escapeHtml(a.title)}</option>`)
    .join('')}`;

  filter.addEventListener('change', () => {
    selectedSubId = null;
    renderGradingList();
  });

  await renderGradingList();
}

runPageInit(init);
