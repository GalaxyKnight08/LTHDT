import { CertificateStatus, UserRole } from '../../domain/enums/LmsEnums.js';
import {
  bootstrapProtectedPage,
  formatDateVN,
  formatStatusLabel,
  getTermDateDefaults,
  matchesRealtimeTables,
  runPageInit,
  setFieldError,
} from '../shared/appShell.js';
import { downloadCsvFile, triggerPrintPdfReport } from '../shared/exportUtils.js';
import { escapeHtml } from '../shared/toast.js';

let ctx = null;
let currentRows = [];

async function renderReport() {
  const fromEl = document.getElementById('from-date');
  const toEl = document.getElementById('to-date');
  const errEl = document.getElementById('err-cert-date-range');
  const fromDate = fromEl.value;
  const toDate = toEl.value;
  const badRange = Boolean(fromDate && toDate && fromDate > toDate);
  setFieldError(toEl, errEl, badRange ? 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.' : '');
  if (badRange) return;
  const rep = await ctx.container.services.reportService.getCertificateStatsReport(ctx.currentUser, {
    fromDate,
    toDate,
  });
  currentRows = rep.rows;

  document.getElementById('c-total').textContent = String(rep.metrics.total);
  document.getElementById('c-issued').textContent = String(rep.metrics.issuedCount);
  document.getElementById('c-issued-pct').textContent = `${rep.metrics.issuedPercent}% tổng số chứng chỉ`;
  document.getElementById('c-revoked').textContent = String(rep.metrics.revokedCount);

  const tbody = document.getElementById('cert-rep-tbody');
  if (rep.rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="p-6 text-center text-light-on-surface-variant">Không có chứng chỉ nào trong khoảng thời gian đã chọn.</td></tr>`;
    return;
  }

  tbody.innerHTML = rep.rows
    .map((c) => {
      const isIssued = c.status === CertificateStatus.ISSUED;
      return `
        <tr class="hover:bg-light-surface-container-low">
          <td class="px-gutter-lg py-3 font-mono text-mono-md ${isIssued ? 'text-light-primary' : 'text-light-error'}">${escapeHtml(c.certCode)}</td>
          <td class="px-gutter-md py-3 font-label text-label-lg">${escapeHtml(c.studentNameSnap)}</td>
          <td class="px-gutter-md py-3 font-body text-body-md text-light-on-surface-variant">${escapeHtml(c.courseNameSnap)}</td>
          <td class="px-gutter-md py-3 font-mono text-mono-md tabular-nums">${formatDateVN(c.issuedAt)}</td>
          <td class="px-gutter-md py-3"><span class="px-2 py-0.5 rounded-sm font-label text-label-sm whitespace-nowrap ${isIssued ? 'bg-light-secondary-container text-light-on-secondary-container' : 'bg-light-error-container text-light-on-error-container'}">${escapeHtml(formatStatusLabel(c.status))}</span></td>
          <td class="px-gutter-lg py-3 font-body text-body-md text-light-on-surface-variant">${escapeHtml(c.revokeReason || '—')}</td>
        </tr>
      `;
    })
    .join('');
}

async function init() {
  const certRepRtTables = ['certificates', 'enrollments', 'courses', 'classes'];
  ctx = await bootstrapProtectedPage({
    activeNavKey: 'report-certs',
    allowedRoles: [UserRole.ADMIN],
    realtimeTables: ['notifications', 'result_discussions', ...certRepRtTables],
    onEventSync: async (evt) => {
      if (!matchesRealtimeTables(evt, certRepRtTables)) return;
      await renderReport();
    },
  });
  if (!ctx) return;

  const defaults = getTermDateDefaults();
  const fromEl = document.getElementById('from-date');
  const toEl = document.getElementById('to-date');
  if (fromEl && !fromEl.value) fromEl.value = defaults.fromDate;
  if (toEl && !toEl.value) toEl.value = defaults.toDate;

  fromEl?.addEventListener('change', renderReport);
  toEl?.addEventListener('change', renderReport);
  document.getElementById('btn-export-csv')?.addEventListener('click', () => {
    downloadCsvFile(
      'bao-cao-chung-chi.csv',
      ['Mã chứng chỉ', 'Họ tên', 'Khóa học', 'Ngày cấp', 'Trạng thái', 'Lý do thu hồi'],
      currentRows.map((c) => [c.certCode, c.studentNameSnap, c.courseNameSnap, formatDateVN(c.issuedAt), formatStatusLabel(c.status), c.revokeReason || ''])
    );
  });
  document.getElementById('btn-export-pdf')?.addEventListener('click', triggerPrintPdfReport);
  await renderReport();
}

runPageInit(init);
