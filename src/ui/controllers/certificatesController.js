import { CertificateStatus, UserRole } from '../../domain/enums/LmsEnums.js';
import {
  bootstrapProtectedPage,
  formatDateVN,
  formatStatusLabel,
  isTypingInForm,
  matchesRealtimeTables,
  runPageInit,
  setFieldError,
  withButtonBusy,
} from '../shared/appShell.js';
import { escapeHtml, showToast } from '../shared/toast.js';

let ctx = null;
let selectedCertId = null;
let verifyFilterCode = '';

async function renderCandidates() {
  const panel = document.getElementById('admin-candidates-panel');
  if (ctx.currentUser.role !== UserRole.ADMIN) {
    panel.classList.add('hidden');
    return;
  }
  panel.classList.remove('hidden');
  const candidates = await ctx.container.services.certificateService.listIssuanceCandidates(ctx.currentUser);
  document.getElementById('candidates-count').textContent = `${candidates.length} học viên đủ điều kiện`;
  const host = document.getElementById('candidates-list');

  if (candidates.length === 0) {
    host.innerHTML = `<div class="md:col-span-2 text-body-md text-light-on-surface-variant">Hiện chưa có học viên mới đủ điều kiện cấp chứng chỉ.</div>`;
    return;
  }

  host.innerHTML = candidates
    .map((c) => `
      <div class="rounded bg-light-surface-container-lowest border border-light-outline-variant p-gutter-md flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="font-label text-label-lg text-light-on-surface">${escapeHtml(c.studentName)}</div>
          <div class="font-body text-body-md text-light-on-surface-variant truncate">${escapeHtml(c.classCode)} · Cuối kỳ: <strong>${c.finalScore}</strong> / min ${c.minScore}</div>
        </div>
        <button type="button" data-issue-enr="${escapeHtml(c.enrollmentId)}" class="px-3 py-1.5 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-sm shrink-0">Cấp chứng chỉ</button>
      </div>
    `)
    .join('');

  host.querySelectorAll('[data-issue-enr]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await withButtonBusy(btn, 'Đang cấp...', async () => {
        try {
          const cert = await ctx.container.services.certificateService.issueCertificate(ctx.currentUser, btn.dataset.issueEnr);
          selectedCertId = cert.id;
          showToast(`Đã cấp chứng chỉ ${cert.certCode}.`, 'success');
          await renderAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  });
}

async function renderCertificates() {
  const certs = await ctx.container.services.certificateService.listCertificates(ctx.currentUser, {
    search: verifyFilterCode,
  });

  const listHost = document.getElementById('cert-list');
  if (certs.length === 0) {
    listHost.innerHTML = `<div class="p-6 rounded border border-light-outline-variant text-center text-light-on-surface-variant">Không tìm thấy chứng chỉ nào phù hợp.</div>`;
    document.getElementById('cert-detail').innerHTML = `<div class="text-light-on-surface-variant">Không có chứng chỉ để hiển thị.</div>`;
    return;
  }

  if (!selectedCertId || !certs.some((c) => c.id === selectedCertId)) {
    selectedCertId = certs[0].id;
  }

  listHost.innerHTML = certs
    .map((c) => {
      const selected = c.id === selectedCertId;
      const isIssued = c.status === CertificateStatus.ISSUED;
      return `
        <button type="button" data-cert-id="${escapeHtml(c.id)}" class="w-full text-left rounded p-gutter-md border flex flex-col gap-1 transition-colors ${
        selected ? 'bg-light-surface-container-low border-light-primary' : 'bg-light-surface-container-lowest border-light-outline-variant hover:bg-light-surface-container-low'
      }">
          <div class="flex items-center justify-between w-full">
            <span class="font-mono text-mono-md ${isIssued ? 'text-light-primary' : 'text-light-error'}">${escapeHtml(c.certCode)}</span>
            <span class="px-2 py-0.5 rounded-sm font-label text-label-sm whitespace-nowrap ${isIssued ? 'bg-light-secondary-container text-light-on-secondary-container' : 'bg-light-error-container text-light-on-error-container'}">${escapeHtml(formatStatusLabel(c.status))}</span>
          </div>
          <h3 class="font-title text-title-md text-light-on-surface">${escapeHtml(c.studentNameSnap)}</h3>
          <p class="font-body text-body-md text-light-on-surface-variant">${escapeHtml(c.courseNameSnap)} · ${formatDateVN(c.issuedAt)}</p>
        </button>
      `;
    })
    .join('');

  listHost.querySelectorAll('[data-cert-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedCertId = btn.dataset.certId;
      renderCertificates();
    });
  });

  const active = certs.find((c) => c.id === selectedCertId);
  const s = active.scoresSnap || {};
  const isIssued = active.status === CertificateStatus.ISSUED;
  const isAdmin = ctx.currentUser.role === UserRole.ADMIN;

  const detailHost = document.getElementById('cert-detail');
  detailHost.innerHTML = `
    <header class="flex flex-wrap items-start justify-between gap-2 pb-gutter-md border-b border-light-outline-variant">
      <div class="min-w-0">
        <span class="font-label text-label-sm text-light-on-surface-variant">BẢN CHỤP CỐ ĐỊNH LÚC CẤP CHỨNG CHỈ</span>
        <h2 class="font-headline text-headline-md text-light-on-surface mt-1 break-words">Chứng chỉ ${escapeHtml(active.certCode)}</h2>
      </div>
      <span class="px-2.5 py-1 rounded-sm font-label text-label-sm whitespace-nowrap ${isIssued ? 'bg-light-secondary-container text-light-on-secondary-container' : 'bg-light-error-container text-light-on-error-container'}">${escapeHtml(formatStatusLabel(active.status))}</span>
    </header>

    <dl class="rounded bg-light-surface-container-low border border-light-outline-variant p-4 sm:p-gutter-lg grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
      <div class="flex flex-col gap-0.5 min-w-0">
        <dt class="font-label text-label-sm text-light-on-surface-variant">Họ và tên học viên</dt>
        <dd class="font-title text-title-md text-light-on-surface break-words">${escapeHtml(active.studentNameSnap)}</dd>
      </div>
      <div class="flex flex-col gap-0.5 min-w-0">
        <dt class="font-label text-label-sm text-light-on-surface-variant">Ngày cấp chứng chỉ</dt>
        <dd class="font-mono text-mono-md text-light-on-surface tabular-nums">${formatDateVN(active.issuedAt)}</dd>
      </div>
      <div class="sm:col-span-2 flex flex-col gap-0.5 min-w-0">
        <dt class="font-label text-label-sm text-light-on-surface-variant">Khóa học</dt>
        <dd class="font-body text-body-lg text-light-on-surface break-words">${escapeHtml(active.courseNameSnap)}</dd>
      </div>
      <div class="sm:col-span-2 flex flex-col gap-2 pt-2 border-t border-light-outline-variant">
        <dt class="font-label text-label-sm text-light-on-surface-variant">Kết quả kỳ thi cuối kỳ (cố định lúc cấp)</dt>
        <dd class="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <div class="rounded bg-light-surface-container-lowest border border-light-outline-variant p-2 text-center">
            <div class="font-label text-label-sm text-light-on-surface-variant">Listening</div>
            <div class="font-mono text-mono-md text-light-on-surface tabular-nums">${s.listening ?? '—'}</div>
          </div>
          <div class="rounded bg-light-surface-container-lowest border border-light-outline-variant p-2 text-center">
            <div class="font-label text-label-sm text-light-on-surface-variant">Speaking</div>
            <div class="font-mono text-mono-md text-light-on-surface tabular-nums">${s.speaking ?? '—'}</div>
          </div>
          <div class="rounded bg-light-surface-container-lowest border border-light-outline-variant p-2 text-center">
            <div class="font-label text-label-sm text-light-on-surface-variant">Reading</div>
            <div class="font-mono text-mono-md text-light-on-surface tabular-nums">${s.reading ?? '—'}</div>
          </div>
          <div class="rounded bg-light-surface-container-lowest border border-light-outline-variant p-2 text-center">
            <div class="font-label text-label-sm text-light-on-surface-variant">Writing</div>
            <div class="font-mono text-mono-md text-light-on-surface tabular-nums">${s.writing ?? '—'}</div>
          </div>
          <div class="col-span-2 sm:col-span-1 rounded bg-light-primary text-light-on-primary p-2 text-center">
            <div class="font-label text-label-sm opacity-90">Overall</div>
            <div class="font-mono text-mono-md tabular-nums">${s.overall ?? '—'}</div>
          </div>
        </dd>
      </div>
    </dl>

    ${
      !isIssued
        ? `<div class="rounded bg-light-error-container text-light-on-error-container p-gutter-md">
             <div class="font-label text-label-lg">Chứng chỉ đã bị thu hồi (${formatDateVN(active.revokedAt)})</div>
             <div class="font-body text-body-md mt-1 break-words">Lý do: ${escapeHtml(active.revokeReason)}</div>
           </div>`
        : isAdmin
          ? `<form id="revoke-form" novalidate class="rounded bg-light-surface-container-low border border-light-outline-variant p-gutter-md flex flex-col gap-2">
               <label for="revoke-reason" class="font-label text-label-lg text-light-on-surface">Thu hồi chứng chỉ (Chỉ Admin)</label>
               <input id="revoke-reason" type="text" required aria-describedby="err-revoke-reason" placeholder="Nhập lý do thu hồi bắt buộc (tối thiểu 5 ký tự)..." class="rounded bg-light-surface-container-lowest border border-light-outline-variant px-3 py-2 font-body text-body-md">
               <span id="err-revoke-reason" role="alert" class="hidden font-label text-label-sm text-light-error"></span>
               <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                 <span class="font-body text-body-md text-light-on-surface-variant">Thông tin đã cấp không thể chỉnh sửa hoặc xóa.</span>
                 <button type="submit" class="px-gutter-md py-2 rounded bg-light-error-container text-light-on-error-container border border-light-outline-variant hover:bg-light-error hover:text-light-on-error font-label text-label-lg">Thu hồi chứng chỉ</button>
               </div>
             </form>`
          : `<div class="font-body text-body-md text-light-on-surface-variant">Chứng chỉ hợp lệ. Thao tác thu hồi chỉ thuộc thẩm quyền Quản trị viên (Admin).</div>`
    }
  `;

  const revokeForm = document.getElementById('revoke-form');
  const revokeInputEl = document.getElementById('revoke-reason');
  const revokeErrEl = document.getElementById('err-revoke-reason');
  const validateRevokeReason = (val) => {
    const trimmed = String(val ?? '').trim();
    if (!trimmed) return 'Phải nhập lý do thu hồi chứng chỉ.';
    if (trimmed.length < 5) return 'Phải nhập lý do thu hồi chứng chỉ tối thiểu 5 ký tự.';
    return '';
  };
  revokeInputEl?.addEventListener('input', () => setFieldError(revokeInputEl, revokeErrEl, validateRevokeReason(revokeInputEl.value)));

  revokeForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = validateRevokeReason(revokeInputEl.value);
    setFieldError(revokeInputEl, revokeErrEl, msg);
    if (msg) {
      revokeInputEl.focus();
      return;
    }
    const submitBtn = revokeForm.querySelector('button[type="submit"]');
    await withButtonBusy(submitBtn, 'Đang thu hồi...', async () => {
      try {
        await ctx.container.services.certificateService.revokeCertificate(
          ctx.currentUser,
          active.id,
          revokeInputEl.value
        );
        showToast(`Đã thu hồi chứng chỉ ${active.certCode}.`, 'warning');
        await renderAll();
      } catch (err) {
        const errMsg = err.message || 'Không thu hồi được chứng chỉ.';
        if (/lý do|thu hồi/i.test(errMsg)) {
          setFieldError(revokeInputEl, revokeErrEl, errMsg);
          revokeInputEl.focus();
        } else {
          showToast(errMsg, 'error');
        }
      }
    });
  });
}

async function renderAll() {
  await Promise.all([renderCandidates(), renderCertificates()]);
}

async function init() {
  const certRtTables = ['certificates', 'enrollments', 'assessment_results', 'lesson_progress'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'certificates',
    allowedRoles: [UserRole.ADMIN, UserRole.STUDENT],
    realtimeTables: ['notifications', 'result_discussions', ...certRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, certRtTables)) return;
      if (isTypingInForm()) return;
      await renderAll();
    },
  });
  if (!ctx) return;

  const verifyForm = document.getElementById('verify-form');
  verifyForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = document.getElementById('verify-input').value.trim();
    if (!code) {
      verifyFilterCode = '';
      await renderCertificates();
      return;
    }
    const submitBtn = verifyForm.querySelector('button[type="submit"]');
    await withButtonBusy(submitBtn, 'Đang tra cứu...', async () => {
      try {
        const found = await ctx.container.services.certificateService.verifyByCertCode(ctx.currentUser, code);
        if (!found) {
          showToast(`Không tìm thấy chứng chỉ với mã ${code}.`, 'warning');
        } else {
          selectedCertId = found.id;
          verifyFilterCode = found.certCode;
          showToast(`Xác thực thành công: ${found.certCode} (${formatStatusLabel(found.status)}).`, 'success');
        }
        await renderCertificates();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  document.getElementById('btn-reset-verify')?.addEventListener('click', () => {
    document.getElementById('verify-input').value = '';
    verifyFilterCode = '';
    renderCertificates();
  });

  await renderAll();
}

runPageInit(init);
