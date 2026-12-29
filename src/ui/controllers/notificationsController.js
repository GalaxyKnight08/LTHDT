import { NotificationService } from '../../bll/NotificationService.js';
import { NotificationType, UserRole } from '../../domain/enums/LmsEnums.js';
import {
  bootstrapProtectedPage,
  clearFieldErrors,
  formatDateTimeVN,
  formatNotificationTypeLabel,
  formatShortId,
  runPageInit,
  setFieldError,
  withButtonBusy,
} from '../shared/appShell.js';
import { escapeHtml, showToast } from '../shared/toast.js';

let ctx = null;
let selectedNotifId = null;

async function renderNotifications() {
  const filterUnread = document.getElementById('chk-unread-only').checked;
  const items = await ctx.container.services.notificationService.listForUser(ctx.currentUser, { filterUnread });
  const listHost = document.getElementById('notif-list');
  document.getElementById('notif-count').textContent = `${items.length} thông báo`;

  if (items.length === 0) {
    listHost.innerHTML = `<div class="p-6 text-center text-light-on-surface-variant">Không có thông báo nào.</div>`;
    document.getElementById('notif-detail-card').innerHTML = `<div class="text-light-on-surface-variant">Chọn một thông báo để xem chi tiết.</div>`;
    return;
  }

  if (!selectedNotifId || !items.some((n) => n.id === selectedNotifId)) {
    selectedNotifId = items[0].id;
  }

  listHost.innerHTML = items
    .map((n) => {
      const selected = n.id === selectedNotifId;
      const unreadDot = !n.isRead ? `<span class="w-2 h-2 rounded-full bg-light-primary shrink-0"></span>` : '';
      return `
        <button type="button" data-notif-id="${escapeHtml(n.id)}" class="w-full text-left p-gutter-md border-b border-light-outline-variant flex items-start justify-between gap-2 ${
        selected ? 'bg-light-surface-container-low border-l-4 border-l-light-primary' : 'bg-light-surface-container-lowest hover:bg-light-surface-container-low'
      }">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              ${unreadDot}
              <span class="font-label text-label-sm text-light-primary">${escapeHtml(formatNotificationTypeLabel(n.type))}</span>
              <span class="font-mono text-[12px] text-light-on-surface-variant">${escapeHtml(n.classCode)}</span>
            </div>
            <div class="font-label text-label-lg text-light-on-surface truncate">${escapeHtml(n.title)}</div>
            <div class="font-body text-body-md text-light-on-surface-variant truncate">${escapeHtml(n.senderName)} · ${formatDateTimeVN(n.createdAt)}</div>
          </div>
        </button>
      `;
    })
    .join('');

  listHost.querySelectorAll('button[data-notif-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedNotifId = btn.dataset.notifId;
      renderNotifications();
    });
  });

  const activeItem = items.find((n) => n.id === selectedNotifId);
  renderDetail(activeItem);
}

function renderDetail(n) {
  if (!n) return;
  const host = document.getElementById('notif-detail-card');
  const markReadBtn = !n.isRead
    ? `<button id="btn-mark-read" type="button" class="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-lg">Đánh dấu đã đọc</button>`
    : `<span class="px-2 py-1 rounded bg-light-surface-container-low border border-light-outline-variant font-label text-label-sm">Đã đọc lúc ${formatDateTimeVN(n.readAt)}</span>`;

  const canDelete = NotificationService.canDelete(ctx.currentUser, n);
  const deleteBtnHtml = canDelete
    ? `<button id="btn-delete-notif" type="button" class="px-gutter-md py-2 rounded bg-light-error-container text-light-on-error-container hover:opacity-90 font-label text-label-lg">Xóa thông báo</button>`
    : `<span class="font-label text-label-sm text-light-on-surface-variant">Bạn chỉ có thể xóa thông báo do mình gửi hoặc nhận.</span>`;

  const hasThreadLink =
    n.type === NotificationType.GRADED || n.type === NotificationType.DISCUSSION;
  const gotoDiscussionBtnHtml = hasThreadLink
    ? `<button id="btn-goto-discussion" type="button" class="inline-flex items-center gap-1.5 px-gutter-md py-2 rounded bg-light-surface-container-low border border-light-primary text-light-primary hover:bg-light-primary hover:text-light-on-primary font-label text-label-lg transition-colors">
         <span class="material-symbols-outlined text-[18px]" aria-hidden="true">forum</span>
         <span>Đi đến tin nhắn</span>
       </button>`
    : '';

  host.innerHTML = `
    <div class="flex flex-wrap items-start justify-between gap-2 pb-gutter-md border-b border-light-outline-variant">
      <div>
        <span class="font-label text-label-sm text-light-primary">${escapeHtml(formatNotificationTypeLabel(n.type))} · ${escapeHtml(n.classCode)}</span>
        <h2 class="font-headline text-headline-md text-light-on-surface mt-1">${escapeHtml(n.title)}</h2>
        <div class="font-body text-body-md text-light-on-surface-variant mt-1">Người gửi: ${escapeHtml(n.senderName)} · ${formatDateTimeVN(n.createdAt)}</div>
      </div>
      <span title="${escapeHtml(n.id)}" class="font-mono text-[12px] px-2 py-1 rounded bg-light-surface-container-low border border-light-outline-variant shrink-0 whitespace-nowrap">${escapeHtml(formatShortId(n.id))}</span>
    </div>
    <p class="font-body text-body-lg text-light-on-surface py-gutter-md">${escapeHtml(n.content)}</p>
    <div class="pt-gutter-md border-t border-light-outline-variant flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2">
        ${markReadBtn}
        ${gotoDiscussionBtnHtml}
      </div>
      ${deleteBtnHtml}
    </div>
  `;

  document.getElementById('btn-goto-discussion')?.addEventListener('click', async () => {
    try {
      if (!n.isRead && (n.recipientId === ctx.currentUser.id || ctx.currentUser.role === UserRole.ADMIN)) {
        await ctx.container.services.notificationService.markRead(ctx.currentUser, n.id);
      }
      const targetResultId =
        await ctx.container.services.assessmentService.findDiscussionResultIdForNotification(ctx.currentUser, n);
      window.location.href = targetResultId
        ? `f1.4.5-discussions.html?resultId=${encodeURIComponent(targetResultId)}`
        : 'f1.4.5-discussions.html';
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-mark-read')?.addEventListener('click', async () => {
    try {
      await ctx.container.services.notificationService.markRead(ctx.currentUser, n.id);
      showToast('Đã đánh dấu đã đọc.', 'success');
      await renderNotifications();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  const delNotifBtn = document.getElementById('btn-delete-notif');
  delNotifBtn?.addEventListener('click', async () => {
    await withButtonBusy(delNotifBtn, 'Đang xóa...', async () => {
      try {
        await ctx.container.services.notificationService.deleteNotification(ctx.currentUser, n.id);
        selectedNotifId = null;
        showToast('Đã xóa thông báo.', 'warning');
        await renderNotifications();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

async function init() {
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'notifications',
    onEventSync: () => renderNotifications(),
  });
  if (!ctx) return;

  const canCompose = ctx.currentUser.role !== UserRole.STUDENT;
  const composePanel = document.getElementById('compose-panel');
  composePanel.classList.toggle('hidden', !canCompose);

  if (canCompose) {
    const classes = await ctx.container.services.academicService.listClasses(ctx.currentUser);
    const classSelect = document.getElementById('compose-class');
    const recipientHint = document.getElementById('compose-recipients-hint');
    classSelect.innerHTML = classes
      .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.classCode)} — ${escapeHtml(c.className)} (${c.studentCount} HV)</option>`)
      .join('');

    const updateRecipientHint = async () => {
      if (!recipientHint || !classSelect.value) return;
      const roster = (await ctx.container.services.academicService
        .getClassRoster(ctx.currentUser, classSelect.value))
        .filter((r) => r.status !== 'DROPPED');
      if (roster.length === 0) {
        recipientHint.textContent = 'Lớp này hiện chưa có học viên đang theo học để nhận thông báo.';
      } else {
        recipientHint.textContent = `Người nhận (${roster.length} HV): ${roster.map((r) => r.studentName).join(', ')}`;
      }
    };
    classSelect.addEventListener('change', updateRecipientHint);
    await updateRecipientHint();

    const composeForm = document.getElementById('compose-form');
    const composeClassErrEl = document.getElementById('err-compose-class');
    const composeTitleEl = document.getElementById('compose-title');
    const composeTitleErrEl = document.getElementById('err-compose-title');
    const composeContentEl = document.getElementById('compose-content');
    const composeContentErrEl = document.getElementById('err-compose-content');
    const validateComposeTitle = (val) => {
      const trimmed = String(val ?? '').trim();
      if (!trimmed) return 'Tiêu đề thông báo không được để trống.';
      if (trimmed.length < 2) return 'Tiêu đề thông báo phải có ít nhất 2 ký tự.';
      return '';
    };
    const validateComposeContent = (val) => {
      const trimmed = String(val ?? '').trim();
      if (!trimmed) return 'Nội dung thông báo không được để trống.';
      if (trimmed.length < 2) return 'Nội dung thông báo phải có ít nhất 2 ký tự.';
      return '';
    };
    classSelect?.addEventListener('change', () => setFieldError(classSelect, composeClassErrEl, classSelect.value ? '' : 'Vui lòng chọn lớp học nhận thông báo.'));
    composeTitleEl?.addEventListener('input', () => setFieldError(composeTitleEl, composeTitleErrEl, validateComposeTitle(composeTitleEl.value)));
    composeContentEl?.addEventListener('input', () => setFieldError(composeContentEl, composeContentErrEl, validateComposeContent(composeContentEl.value)));

    composeForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const classMsg = classSelect.value ? '' : 'Vui lòng chọn lớp học nhận thông báo.';
      const titleMsg = validateComposeTitle(composeTitleEl.value);
      const contentMsg = validateComposeContent(composeContentEl.value);
      setFieldError(classSelect, composeClassErrEl, classMsg);
      setFieldError(composeTitleEl, composeTitleErrEl, titleMsg);
      setFieldError(composeContentEl, composeContentErrEl, contentMsg);
      if (classMsg || titleMsg || contentMsg) {
        (classMsg ? classSelect : titleMsg ? composeTitleEl : composeContentEl).focus();
        return;
      }

      const submitBtn = composeForm.querySelector('button[type="submit"]');
      await withButtonBusy(submitBtn, 'Đang gửi...', async () => {
        try {
          const activeClassId = classSelect.value;
          const sent = await ctx.container.services.notificationService.sendToClass(ctx.currentUser, {
            classId: activeClassId,
            title: composeTitleEl.value,
            content: composeContentEl.value,
          });
          composeTitleEl.value = '';
          composeContentEl.value = '';
          classSelect.value = activeClassId;
          clearFieldErrors([
            [classSelect, composeClassErrEl],
            [composeTitleEl, composeTitleErrEl],
            [composeContentEl, composeContentErrEl],
          ]);
          showToast(`Đã gửi thông báo tới ${sent.length} học viên trong lớp.`, 'success');
          await renderNotifications();
        } catch (err) {
          const msg = err.message || 'Không gửi được thông báo.';
          if (/tiêu đề/i.test(msg)) {
            setFieldError(composeTitleEl, composeTitleErrEl, msg);
            composeTitleEl.focus();
          } else if (/nội dung/i.test(msg)) {
            setFieldError(composeContentEl, composeContentErrEl, msg);
            composeContentEl.focus();
          } else if (/học viên|lớp/i.test(msg)) {
            setFieldError(classSelect, composeClassErrEl, msg);
            classSelect.focus();
          } else {
            showToast(msg, 'error');
          }
        }
      });
    });
  }

  document.getElementById('chk-unread-only')?.addEventListener('change', renderNotifications);
  await renderNotifications();
}

runPageInit(init);
