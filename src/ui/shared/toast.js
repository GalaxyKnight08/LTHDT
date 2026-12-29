export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function showToast(message, variant = 'success') {
  let host = document.getElementById('lexis-toast-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'lexis-toast-host';
    host.setAttribute('aria-live', 'polite');
    host.className = 'fixed bottom-4 left-4 right-4 sm:left-auto sm:bottom-6 sm:right-6 z-50 flex flex-col gap-2 sm:w-96 pointer-events-none print:hidden';
    document.body.appendChild(host);
  }

  const palette = {
    success: 'bg-light-surface-container-lowest border-light-primary text-light-on-surface',
    info: 'bg-light-surface-container-low border-light-primary text-light-on-surface',
    error: 'bg-light-error-container border-light-error text-light-on-error-container',
    warning: 'bg-light-surface-container-low border-warning text-light-on-surface',
  }[variant] || 'bg-light-surface-container-lowest border-light-outline text-light-on-surface';

  const icon =
    variant === 'error'
      ? 'error'
      : variant === 'warning'
        ? 'warning'
        : variant === 'info'
          ? 'info'
          : 'check_circle';
  const iconTone = variant === 'info' ? 'text-light-primary' : variant === 'warning' ? 'text-warning' : '';

  const el = document.createElement('div');
  el.setAttribute('role', variant === 'error' ? 'alert' : 'status');
  el.className = `pointer-events-auto rounded border px-4 py-3 flex items-start gap-3 shadow-[0_6px_18px_rgba(13,17,18,0.1)] transition-opacity duration-state-change ${palette}`;
  el.innerHTML = `
    <span class="material-symbols-outlined text-[20px] shrink-0 mt-0.5 ${iconTone}" aria-hidden="true">${icon}</span>
    <span class="font-body text-body-md flex-1">${escapeHtml(message)}</span>
    <button type="button" aria-label="Đóng thông báo" class="text-current opacity-70 hover:opacity-100 p-1 -m-1 rounded">
      <span class="material-symbols-outlined text-[18px]" aria-hidden="true">close</span>
    </button>
  `;
  el.querySelector('button').addEventListener('click', () => el.remove());
  host.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}
