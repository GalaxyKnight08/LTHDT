import { UserRole } from '../../domain/enums/LmsEnums.js';
import { bootstrapProtectedPage, formatDateTimeVN, isTypingInForm, matchesRealtimeTables, runPageInit, setFieldError, withButtonBusy } from '../shared/appShell.js';
import { escapeHtml, showToast } from '../shared/toast.js';

let ctx = null;
let selectedResultId = null;

async function renderThreads() {
  const threads = await ctx.container.services.assessmentService.listDiscussionThreads(ctx.currentUser);
  const listHost = document.getElementById('thread-list');

  if (threads.length === 0) {
    listHost.innerHTML = `<div class="p-6 rounded border border-light-outline-variant text-center text-light-on-surface-variant">Chưa có bài đã chấm nào.</div>`;
    document.getElementById('thread-detail').innerHTML = `<div class="text-light-on-surface-variant">Chưa có luồng hỏi đáp để hiển thị.</div>`;
    return;
  }

  if (!selectedResultId || !threads.some((t) => t.result.id === selectedResultId)) {
    selectedResultId = threads[0].result.id;
  }

  listHost.innerHTML = threads
    .map((t) => {
      const selected = t.result.id === selectedResultId;
      return `
        <button type="button" data-res-id="${escapeHtml(t.result.id)}" class="w-full text-left rounded p-gutter-md border flex flex-col gap-1 transition-colors ${
        selected ? 'bg-light-surface-container-low border-light-primary' : 'bg-light-surface-container-lowest border-light-outline-variant hover:bg-light-surface-container-low'
      }">
          <div class="flex items-center justify-between w-full">
            <span class="font-label text-label-sm text-light-primary">${escapeHtml(t.studentName)}</span>
            <span class="font-mono text-mono-md text-light-secondary tabular-nums">Overall ${t.result.averageScore}</span>
          </div>
          <h3 class="font-title text-title-md text-light-on-surface">${escapeHtml(t.assessmentTitle)}</h3>
          <p class="font-body text-body-md text-light-on-surface-variant">${t.messages.length} tin nhắn · ${escapeHtml(t.classCode)}</p>
        </button>
      `;
    })
    .join('');

  listHost.querySelectorAll('[data-res-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedResultId = btn.dataset.resId;
      renderThreads();
    });
  });

  const active = threads.find((t) => t.result.id === selectedResultId);
  const r = active.result;
  const canReply = ctx.currentUser.role !== UserRole.ADMIN;
  const detailHost = document.getElementById('thread-detail');

  const messagesHtml =
    active.messages.length === 0
      ? `<div class="p-4 rounded border border-dashed border-light-outline-variant text-light-on-surface-variant">Chưa có tin nhắn nào trong luồng trao đổi 1–1 này.</div>`
      : active.messages
          .map((m) => {
            const isTeacherMsg = m.senderRole === UserRole.TEACHER;
            return `
              <div class="rounded p-gutter-md border ${
                isTeacherMsg ? 'bg-light-surface-container-lowest border-light-secondary' : 'bg-light-surface-container-low border-light-outline-variant'
              } flex flex-col gap-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-label text-label-lg ${isTeacherMsg ? 'text-light-secondary' : 'text-light-primary'}">${escapeHtml(m.senderName)} (${isTeacherMsg ? 'Giảng viên' : 'Học viên'})</span>
                  <span class="font-mono text-mono-md text-light-on-surface-variant tabular-nums">${formatDateTimeVN(m.createdAt)}</span>
                </div>
                <p class="font-body text-body-md text-light-on-surface">${escapeHtml(m.content)}</p>
              </div>
            `;
          })
          .join('');

  detailHost.innerHTML = `
    <header class="flex flex-wrap items-center justify-between gap-2 pb-gutter-md border-b border-light-outline-variant">
      <div>
        <h2 class="font-headline text-headline-md text-light-on-surface">Trao đổi 1–1: ${escapeHtml(active.studentName)} &amp; ${escapeHtml(active.teacherName)}</h2>
        <span class="font-mono text-mono-md text-light-on-surface-variant tabular-nums">L: ${r.listeningScore ?? '—'} · S: ${r.speakingScore ?? '—'} · R: ${r.readingScore ?? '—'} · W: ${r.writingScore ?? '—'} · Overall: ${r.averageScore}</span>
      </div>
      <span class="px-2 py-1 rounded-sm bg-light-surface-container-high font-label text-label-sm">Lịch sử trao đổi được bảo lưu</span>
    </header>
    <div class="flex flex-col gap-gutter-md">${messagesHtml}</div>
    ${
      canReply
        ? `<form id="reply-form" novalidate class="flex flex-col gap-gutter-md pt-gutter-md border-t border-light-outline-variant">
             <div class="rounded bg-light-surface-container-low border border-light-outline-variant px-3 py-2 font-body text-body-md text-light-on-surface-variant">
               Người nhận trực tiếp (1–1): <strong class="text-light-on-surface">${escapeHtml(ctx.currentUser.role === UserRole.TEACHER ? `${active.studentName} (${active.studentPhone || active.studentEmail || ''})` : active.teacherName)}</strong>
             </div>
             <label class="flex flex-col gap-1">
               <span class="font-label text-label-lg">Tin nhắn mới</span>
               <textarea id="reply-content" rows="3" required aria-describedby="err-reply-content" placeholder="Nhập câu hỏi hoặc phản hồi giải đáp..." class="w-full rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-body text-body-md"></textarea>
               <span id="err-reply-content" role="alert" class="hidden font-label text-label-sm text-light-error"></span>
             </label>
             <footer class="flex justify-end">
               <button type="submit" class="px-gutter-lg py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-lg">Gửi tới ${escapeHtml(ctx.currentUser.role === UserRole.TEACHER ? active.studentName : active.teacherName)}</button>
             </footer>
           </form>`
        : `<div class="pt-gutter-md border-t border-light-outline-variant font-body text-body-md text-light-on-surface-variant">Chế độ Admin: Chỉ theo dõi (Read-Only).</div>`
    }
  `;

  const replyForm = document.getElementById('reply-form');
  const replyEl = document.getElementById('reply-content');
  const replyErrEl = document.getElementById('err-reply-content');
  const validateReply = (val) => {
    const trimmed = String(val ?? '').trim();
    if (!trimmed) return 'Vui lòng nhập nội dung tin nhắn.';
    if (trimmed.length < 2) return 'Nội dung trao đổi tối thiểu 2 ký tự.';
    return '';
  };
  replyEl?.addEventListener('input', () => setFieldError(replyEl, replyErrEl, validateReply(replyEl.value)));

  replyForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = validateReply(replyEl.value);
    setFieldError(replyEl, replyErrEl, msg);
    if (msg) {
      replyEl.focus();
      return;
    }
    const submitBtn = replyForm.querySelector('button[type="submit"]');
    await withButtonBusy(submitBtn, 'Đang gửi...', async () => {
      try {
        await ctx.container.services.assessmentService.postDiscussionMessage(ctx.currentUser, {
          resultId: r.id,
          content: replyEl.value,
        });
        const receiverLabel = ctx.currentUser.role === UserRole.TEACHER ? active.studentName : active.teacherName;
        showToast(`Đã gửi tin nhắn tới ${receiverLabel}.`, 'success');
        await renderThreads();
      } catch (err) {
        const errMsg = err.message || 'Không gửi được tin nhắn.';
        if (/nội dung|ký tự/i.test(errMsg)) {
          setFieldError(replyEl, replyErrEl, errMsg);
          replyEl.focus();
        } else {
          showToast(errMsg, 'error');
        }
      }
    });
  });
}

async function init() {
  const discRtTables = ['result_discussions', 'assessment_results'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'discussions',
    allowedRoles: [UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT],
    realtimeTables: ['notifications', ...discRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, discRtTables)) return;
      if (isTypingInForm()) return;
      await renderThreads();
    },
  });
  if (!ctx) return;

  const params = new URLSearchParams(window.location.search);
  const preselectId = params.get('resultId');
  if (preselectId) {
    selectedResultId = preselectId;
  }

  await renderThreads();
  if (preselectId) {
    document.getElementById('reply-content')?.focus();
  }
}

runPageInit(init);
