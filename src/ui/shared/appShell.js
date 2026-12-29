import { APP_CONFIG } from '../../../config/app.config.js';
import { createAppContainer } from '../../appContainer.js';
import { SupabaseRealtimeClient } from '../../dal/supabase/SupabaseRealtimeClient.js';
import { UserRole } from '../../domain/enums/LmsEnums.js';
import { UiSyncObserver } from '../../domain/patterns/observer/UiSyncObserver.js';
import { escapeHtml, showToast } from './toast.js';

export function formatDateVN(isoOrDate) {
  if (!isoOrDate) return '—';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export function formatDateTimeVN(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${formatDateVN(d)} ${hh}:${min}`;
}

export const WEEKDAY_ORDER = Object.freeze(['2', '3', '4', '5', '6', '7', 'CN']);

export function formatDayLabel(dayCode) {
  return dayCode === 'CN' ? 'Chủ nhật' : `Thứ ${dayCode}`;
}

function formatDayListLabel(days = []) {
  const ordered = WEEKDAY_ORDER.filter((d) => days.includes(d));
  if (ordered.length === 0) return '';
  const numeric = ordered.filter((d) => d !== 'CN');
  const hasCN = ordered.includes('CN');
  if (numeric.length > 0 && hasCN) return `Thứ ${numeric.join(', ')}, CN`;
  if (numeric.length > 0) return `Thứ ${numeric.join(', ')}`;
  return 'CN';
}

function parseDaysFromText(dayPart) {
  const found = new Set();
  if (/(?:^|\s|[,;|/·:])(?:cn|chủ\s*nhật|chu\s*nhat)(?=\s|[,;|/·:]|$)/i.test(dayPart)) {
    found.add('CN');
  }
  const normalized = dayPart
    .replace(/(?:thứ|thu)\s*/gi, 'T')
    .replace(/[·|;,/:]+/g, ' ')
    .replace(/[-–—]/g, ' ');
  for (const m of normalized.matchAll(/(?:^|\s)T?([2-7])(?=\s|$)/gi)) {
    found.add(m[1]);
  }
  return WEEKDAY_ORDER.filter((d) => found.has(d));
}

function parseTimeRangeFromText(text) {
  const m = text.match(/(\d{1,2}):(\d{2})\s*(?:[-–—~]|đến)\s*(\d{1,2}):(\d{2})/i);
  if (!m) return { startTime: '', endTime: '', rawMatch: '' };
  const pad = (h) => String(h).padStart(2, '0');
  return { startTime: `${pad(m[1])}:${m[2]}`, endTime: `${pad(m[3])}:${m[4]}`, rawMatch: m[0] };
}

export function parseSchedule(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { days: [], startTime: '', endTime: '', slots: [], raw: '' };

  const slotMap = new Map();
  const segments = text.split(/[;\n]+/).map((s) => s.trim()).filter(Boolean);
  for (const seg of segments) {
    const tr = parseTimeRangeFromText(seg);
    const dayPart = tr.rawMatch ? seg.replace(tr.rawMatch, ' ') : seg;
    const segDays = parseDaysFromText(dayPart);
    segDays.forEach((d) => {
      slotMap.set(d, { day: d, startTime: tr.startTime, endTime: tr.endTime });
    });
  }

  const slots = WEEKDAY_ORDER.filter((d) => slotMap.has(d)).map((d) => slotMap.get(d));
  const fallbackTime = slots.length === 0 ? parseTimeRangeFromText(text) : { startTime: '', endTime: '' };
  const days = slots.map((s) => s.day);
  const firstSlot = slots[0] || null;
  return {
    days,
    startTime: firstSlot ? firstSlot.startTime : fallbackTime.startTime,
    endTime: firstSlot ? firstSlot.endTime : fallbackTime.endTime,
    slots,
    raw: text,
  };
}

export function formatSchedule(input = {}) {
  let slots = [];
  if (Array.isArray(input.slots) && input.slots.length > 0) {
    const dedup = new Map();
    input.slots.forEach((s) => {
      if (s && WEEKDAY_ORDER.includes(s.day)) {
        dedup.set(s.day, {
          day: s.day,
          startTime: String(s.startTime ?? '').trim(),
          endTime: String(s.endTime ?? '').trim(),
        });
      }
    });
    slots = WEEKDAY_ORDER.filter((d) => dedup.has(d)).map((d) => dedup.get(d));
  } else if (Array.isArray(input.days) && input.days.length > 0) {
    const startTime = String(input.startTime ?? '').trim();
    const endTime = String(input.endTime ?? '').trim();
    slots = WEEKDAY_ORDER.filter((d) => input.days.includes(d)).map((d) => ({ day: d, startTime, endTime }));
  } else {
    const start = String(input.startTime ?? '').trim();
    const end = String(input.endTime ?? '').trim();
    if (start && end) return `${start} - ${end}`;
    return start || end;
  }

  // Gom các thứ có cùng khung giờ để hiển thị gọn trên toàn web
  const groups = [];
  const groupIndex = new Map();
  for (const s of slots) {
    const key = `${s.startTime}|${s.endTime}`;
    if (!groupIndex.has(key)) {
      groupIndex.set(key, groups.length);
      groups.push({ days: [], startTime: s.startTime, endTime: s.endTime });
    }
    groups[groupIndex.get(key)].days.push(s.day);
  }

  return groups
    .map((g) => {
      const dayStr = formatDayListLabel(g.days);
      const timeStr = g.startTime && g.endTime ? `${g.startTime} - ${g.endTime}` : g.startTime || g.endTime;
      if (dayStr && timeStr) return `${dayStr} · ${timeStr}`;
      return dayStr || timeStr;
    })
    .filter(Boolean)
    .join('; ');
}

export function formatScheduleDisplay(raw) {
  const parsed = parseSchedule(raw);
  if (parsed.slots.length > 0 || parsed.startTime || parsed.endTime) {
    return formatSchedule(parsed);
  }
  return parsed.raw;
}

export function renderScheduleChipsHtml(raw) {
  const parsed = parseSchedule(raw);
  if (parsed.slots.length === 0) {
    if (!parsed.raw) return '';
    return `<div class="flex flex-wrap gap-1 mt-1"><span class="inline-flex items-center px-2 py-0.5 rounded bg-light-surface-container-low border border-light-outline-variant font-mono text-[12px] text-light-on-surface-variant">${escapeHtml(parsed.raw)}</span></div>`;
  }
  const groups = [];
  const groupIndex = new Map();
  for (const s of parsed.slots) {
    const key = `${s.startTime}|${s.endTime}`;
    if (!groupIndex.has(key)) {
      groupIndex.set(key, groups.length);
      groups.push({ days: [], startTime: s.startTime, endTime: s.endTime });
    }
    groups[groupIndex.get(key)].days.push(s.day);
  }
  const chips = groups
    .map((g) => {
      const dayLabel = g.days.map((d) => (d === 'CN' ? 'CN' : `T${d}`)).join(', ');
      const timeLabel = g.startTime && g.endTime ? `${g.startTime}–${g.endTime}` : g.startTime || g.endTime;
      return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-light-surface-container-low border border-light-outline-variant text-[12px] whitespace-nowrap"><strong class="font-label text-light-primary">${escapeHtml(dayLabel)}</strong>${timeLabel ? `<span class="font-mono text-light-on-surface-variant tabular-nums">${escapeHtml(timeLabel)}</span>` : ''}</span>`;
    })
    .join('');
  return `<div class="flex flex-wrap gap-1 mt-1">${chips}</div>`;
}

function getTabSessionStorage() {
  return typeof sessionStorage !== 'undefined' ? sessionStorage : localStorage;
}

export function saveSession(session, storageKey) {
  getTabSessionStorage().setItem(storageKey, JSON.stringify(session));
}

export function loadSession(storageKey) {
  const raw = getTabSessionStorage().getItem(storageKey);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function clearSession(storageKey) {
  getTabSessionStorage().removeItem(storageKey);
}

const ROLE_LABELS = {
  [UserRole.ADMIN]: { label: 'Admin', icon: 'admin_panel_settings' },
  [UserRole.TEACHER]: { label: 'Giảng viên', icon: 'school' },
  [UserRole.STUDENT]: { label: 'Học viên', icon: 'person' },
};

const STATUS_LABELS = {
  ACTIVE: 'Đang hoạt động',
  LOCKED: 'Đã khóa',
  OPEN: 'Đang mở',
  ARCHIVED: 'Đã lưu trữ',
  UPCOMING: 'Sắp khai giảng',
  CLOSED: 'Đã đóng',
  STUDYING: 'Đang học',
  COMPLETED: 'Hoàn thành',
  DROPPED: 'Ngừng học',
  IN_PROGRESS: 'Đang làm',
  SUBMITTED: 'Đã nộp',
  GRADED: 'Đã chấm',
  AUTO_SUBMITTED: 'Tự động nộp',
  ISSUED: 'Hiệu lực',
  REVOKED: 'Đã thu hồi',
  DRAFT: 'Bản nháp',
  PUBLISHED: 'Đã xuất bản',
};

const NOTIF_TYPE_LABELS = {
  ENROLLMENT: 'Ghi danh',
  ASSIGNMENT: 'Giao bài',
  GRADED: 'Có điểm',
  DISCUSSION: 'Hỏi đáp',
  CERTIFICATE: 'Chứng chỉ',
  MANUAL: 'Thông báo lớp',
  SYSTEM: 'Hệ thống',
};

export function formatRoleLabel(role) {
  return ROLE_LABELS[role]?.label || role || '—';
}

export function updateHeaderUserDisplay(user) {
  if (!user) return;
  const roleLabel = formatRoleLabel(user.role);
  const displayText = `${user.fullName} · ${roleLabel}`;
  const pillLink = document.querySelector('[data-header-user-link]');
  if (pillLink) pillLink.setAttribute('title', displayText);
  document.querySelectorAll('[data-header-user-name]').forEach((el) => {
    el.textContent = displayText;
  });
}

export function formatStatusLabel(status) {
  return STATUS_LABELS[status] || status || '—';
}

export function formatNotificationTypeLabel(type) {
  return NOTIF_TYPE_LABELS[type] || type || 'Thông báo';
}

export function formatShortId(id) {
  if (!id) return '';
  const str = String(id);
  if (str.length <= 14) return str;
  return `#${str.slice(0, 8)}`;
}

export function addDaysIso(offsetDays = 0, baseDate = new Date()) {
  const d = new Date(baseDate.getTime());
  d.setDate(d.getDate() + offsetDays);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function getTermDateDefaults(baseDate = new Date()) {
  return {
    fromDate: addDaysIso(-120, baseDate),
    toDate: addDaysIso(30, baseDate),
  };
}

export function toLocalDatetimeInput(isoOrDate, fallbackDaysOffset = 7) {
  const d = isoOrDate ? new Date(isoOrDate) : new Date(Date.now() + fallbackDaysOffset * 86400000);
  const safe = Number.isNaN(d.getTime()) ? new Date(Date.now() + fallbackDaysOffset * 86400000) : d;
  const pad = (n) => String(n).padStart(2, '0');
  if (!isoOrDate) {
    safe.setHours(23, 59, 0, 0);
  }
  return `${safe.getFullYear()}-${pad(safe.getMonth() + 1)}-${pad(safe.getDate())}T${pad(safe.getHours())}:${pad(safe.getMinutes())}`;
}

export async function withButtonBusy(buttonEl, busyLabel, taskFn) {
  if (!buttonEl) return taskFn();
  if (buttonEl.disabled) return undefined;
  const originalHtml = buttonEl.innerHTML;
  const originalWidth = buttonEl.style.minWidth;
  buttonEl.style.minWidth = `${buttonEl.offsetWidth}px`;
  buttonEl.disabled = true;
  buttonEl.setAttribute('aria-busy', 'true');
  buttonEl.innerHTML = `<span data-lexis-busy-spinner="1" class="inline-flex items-center justify-center gap-1.5"><span class="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" aria-hidden="true"></span><span>${escapeHtml(busyLabel)}</span></span>`;
  try {
    return await taskFn();
  } finally {
    buttonEl.removeAttribute('aria-busy');
    buttonEl.style.minWidth = originalWidth;
    // Chỉ khôi phục nhãn/trạng thái cũ nếu taskFn không tự re-render lại chính nút đó (ví dụ Khóa/Mở khóa, Đóng/Mở lớp, Lưu trữ).
    if (buttonEl.querySelector('[data-lexis-busy-spinner]')) {
      buttonEl.innerHTML = originalHtml;
      buttonEl.disabled = false;
    }
  }
}

export function setFieldError(inputEl, errorEl, message = '') {
  const hasError = Boolean(message);
  if (inputEl) {
    inputEl.setAttribute('aria-invalid', String(hasError));
    inputEl.classList.toggle('border-light-error', hasError);
    inputEl.classList.toggle('border-light-outline-variant', !hasError);
    inputEl.classList.toggle('focus:border-light-error', hasError);
    inputEl.classList.toggle('focus:ring-light-error', hasError);
  }
  if (errorEl) {
    errorEl.textContent = hasError ? message : '';
    errorEl.classList.toggle('hidden', !hasError);
  }
}

export function clearFieldErrors(pairs = []) {
  pairs.forEach(([inputEl, errorEl]) => setFieldError(inputEl, errorEl, ''));
}

export function renderFatalPageError(err) {
  const message = err?.message || 'Không thể tải dữ liệu từ máy chủ. Vui lòng thử lại.';
  showToast(message, 'error');
  const main = document.querySelector('main');
  if (!main) return;
  main.innerHTML = `
    <section class="w-full max-w-xl mx-auto my-8 rounded bg-light-surface-container-lowest border border-light-error p-6 sm:p-gutter-xl flex flex-col items-start gap-4" role="alert">
      <div class="inline-flex items-center gap-2 text-light-error">
        <span class="material-symbols-outlined text-[24px]" aria-hidden="true">error</span>
        <h1 class="font-headline text-headline-md">Không tải được nội dung trang</h1>
      </div>
      <p class="font-body text-body-md text-light-on-surface-variant">${escapeHtml(message)}</p>
      <div class="flex flex-wrap gap-2">
        <button type="button" id="btn-retry-page-load" class="px-gutter-md py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-lg">Thử tải lại</button>
        <a href="../index.html" class="px-gutter-md py-2 rounded bg-light-surface-container-lowest border border-light-outline-variant hover:bg-light-surface-container-low font-label text-label-lg">Về trang đăng nhập</a>
      </div>
    </section>
  `;
  document.getElementById('btn-retry-page-load')?.addEventListener('click', () => window.location.reload());
}

export function runPageInit(initFn) {
  document.addEventListener('DOMContentLoaded', () => {
    Promise.resolve()
      .then(initFn)
      .catch((err) => {
        console.error('[PageInit]', err);
        renderFatalPageError(err);
      });
  });
}

const NAV_GROUPS = [
  {
    id: 'academic',
    label: 'Học vụ',
    items: [
      { key: 'courses', label: 'Khóa học', href: 'f1.2.1-courses.html', roles: [UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT] },
      { key: 'classes', label: 'Lớp học', href: 'f1.2.2-classes.html', roles: [UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT] },
      { key: 'enrollments', label: 'Ghi danh', href: 'f1.2.3-enrollments.html', roles: [UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT] },
    ],
  },
  {
    id: 'learning',
    label: 'Bài học',
    items: [
      { key: 'lessons-edit', label: 'Biên soạn bài học', href: 'f1.3.1-lessons.html', roles: [UserRole.TEACHER] },
      { key: 'curriculum', label: 'Các bài học', href: 'f1.3.2-curriculum.html', roles: [UserRole.STUDENT] },
      { key: 'class-progress', label: 'Tiến độ lớp học', href: 'f1.3.3-progress.html', roles: [UserRole.ADMIN, UserRole.TEACHER] },
    ],
  },
  {
    id: 'assessment',
    label: 'Đánh giá & CC',
    items: [
      { key: 'assessments', label: 'Giao bài & Đề thi', href: 'f1.4.1-assessments.html', roles: [UserRole.TEACHER] },
      { key: 'homework', label: 'Bài tập của tôi', href: 'f1.4.2-homework.html', roles: [UserRole.STUDENT] },
      { key: 'exam', label: 'Phòng thi giám sát', href: 'f1.4.3-exam.html', roles: [UserRole.STUDENT] },
      { key: 'grading', label: 'Chấm điểm & Kết quả', href: 'f1.4.4-grading.html', roles: [UserRole.TEACHER, UserRole.STUDENT] },
      { key: 'discussions', label: 'Hỏi đáp sau chấm', href: 'f1.4.5-discussions.html', roles: [UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT] },
      { key: 'certificates', label: 'Chứng chỉ', href: 'f1.4.6-certificates.html', roles: [UserRole.ADMIN, UserRole.STUDENT] },
    ],
  },
  {
    id: 'reports',
    label: 'Báo cáo',
    items: [
      { key: 'report-grades', label: 'Bảng điểm lớp', href: 'f1.5.2-gradebook.html', roles: [UserRole.ADMIN, UserRole.TEACHER] },
      { key: 'report-skills', label: 'Năng lực 4 kỹ năng', href: 'f1.5.3-competency.html', roles: [UserRole.ADMIN, UserRole.TEACHER] },
      { key: 'report-certs', label: 'Thống kê chứng chỉ', href: 'f1.5.4-cert-report.html', roles: [UserRole.ADMIN] },
      { key: 'report-kpi', label: 'Hiệu suất giảng dạy', href: 'f1.5.5-kpi.html', roles: [UserRole.ADMIN] },
    ],
  },
  {
    id: 'system',
    label: 'Hệ thống',
    items: [
      { key: 'notifications', label: 'Thông báo', href: 'f1.5.1-notifications.html', roles: [UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT] },
      { key: 'users', label: 'Tài khoản', href: 'f1.1.2-users.html', roles: [UserRole.ADMIN] },
      { key: 'profile', label: 'Hồ sơ & Mật khẩu', href: 'f1.1.3-profile.html', roles: [UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT] },
    ],
  },
];

/**
 * Khởi tạo ứng dụng cho mọi trang sau đăng nhập:
 * - Xác thực phiên & phân quyền vai trò
 * - Gắn Shared Top Nav chuẩn LexisEdu + Menu con hover/click, Drawer di động/tablet & Badge thông báo
 * - Tự động detach Observer khi rời trang để chống rò rỉ bộ nhớ
 */
export function matchesRealtimeTables(evt, targetTables = []) {
  if (evt?.type !== 'REALTIME_SYNC') return true;
  if (evt.table && targetTables.includes(evt.table)) return true;
  return Boolean(evt.tables?.some((t) => targetTables.includes(t)));
}

export function isTypingInForm() {
  const el = document.activeElement;
  if (!el || !el.closest?.('form')) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
}

export async function bootstrapProtectedPage({ activeNavKey, allowedRoles = null, onEventSync = null, realtimeTables = ['notifications', 'result_discussions'], minimalHeader = false } = {}) {
  const storageKey = APP_CONFIG.session.storageKey;
  let session = loadSession(storageKey);

  let realtimeClient = null;
  const persistRefreshedSession = (authData) => {
    const latest = loadSession(storageKey) || session;
    if (!latest || !authData?.access_token) return;
    const expiresAt = authData.expires_at
      ? new Date(authData.expires_at * 1000).toISOString()
      : new Date(Date.now() + 60 * 60 * 1000).toISOString();
    session = {
      ...latest,
      accessToken: authData.access_token,
      refreshToken: authData.refresh_token ?? latest.refreshToken ?? null,
      expiresAt,
    };
    saveSession(session, storageKey);
    realtimeClient?.updateAccessToken(session.accessToken);
  };

  let redirectingToLogin = false;
  const handleSessionExpired = () => {
    if (redirectingToLogin) return;
    redirectingToLogin = true;
    clearSession(storageKey);
    window.location.href = '../index.html?expired=1';
  };

  const container = createAppContainer({
    accessToken: session?.accessToken ?? null,
    refreshToken: session?.refreshToken ?? null,
    onSessionRefreshed: persistRefreshedSession,
    onSessionExpired: handleSessionExpired,
  });

  if (!session) {
    handleSessionExpired();
    return null;
  }

  if (container.services.authService.isSessionExpired(session)) {
    if (session.refreshToken && container.supabaseClient?.authRefreshSession) {
      try {
        await container.supabaseClient.authRefreshSession(session.refreshToken);
      } catch {
        handleSessionExpired();
        return null;
      }
    } else {
      handleSessionExpired();
      return null;
    }
  }

  let currentUserEntity = null;
  let initialUnread = 0;
  try {
    if (minimalHeader) {
      currentUserEntity = await container.repos.users.findById(session.user.id);
    } else {
      const [userRes, unreadRes] = await Promise.all([
        container.repos.users.findById(session.user.id),
        container.services.notificationService.getUnreadCount(session.user).catch(() => 0),
      ]);
      currentUserEntity = userRes;
      initialUnread = unreadRes;
    }
  } catch (err) {
    console.error('[bootstrapProtectedPage]', err);
    throw err;
  }
  if (!currentUserEntity || !currentUserEntity.isActive()) {
    clearSession(container.config.session.storageKey);
    window.location.href = '../index.html?locked=1';
    return null;
  }
  const currentUser = currentUserEntity.toPublicDTO();

  if (allowedRoles && !allowedRoles.includes(currentUser.role)) {
    showToast('Vai trò của bạn không được phép truy cập trang này.', 'error');
    window.location.href = '../' + currentUserEntity.getDefaultLandingRoute();
    return null;
  }

  if (!minimalHeader) {
    await renderAppHeader(container, currentUser, activeNavKey, initialUnread);
  }

  // Tách cập nhật DOM khỏi transaction DB (chạy sau commit qua setTimeout(0) và không ném lỗi ngược làm rollback)
  const uiObserver = new UiSyncObserver((evt) => {
    setTimeout(async () => {
      try {
        await refreshUnreadBadge(container, currentUser);
        if (evt.type === 'ENROLLMENT_CREATED') {
          showToast('Đã đồng bộ thông báo ghi danh tới học viên.', 'success');
        } else if (evt.type === 'ASSESSMENT_PUBLISHED') {
          showToast('Đã gửi thông báo giao bài tới học viên trong lớp.', 'success');
        } else if (evt.type === 'RESULT_GRADED') {
          showToast('Đã cập nhật điểm và gửi thông báo tới học viên.', 'success');
        } else if (evt.type === 'CERTIFICATE_ISSUED' || evt.type === 'CERTIFICATE_REVOKED') {
          showToast('Đã gửi thông báo cập nhật chứng chỉ tới học viên.', 'success');
        }
        if (typeof onEventSync === 'function') {
          await onEventSync(evt);
        }
      } catch (err) {
        console.error('[UiSyncObserver]', err);
      }
    }, 0);
  });
  const unsubscribe = container.eventBus.attach(uiObserver);
  const unsubscribeExternalSync = container.dataStore
    ? container.dataStore.onExternalChange(async () => {
        await refreshUnreadBadge(container, currentUser);
        if (typeof onEventSync === 'function') {
          await onEventSync({ type: 'CROSS_TAB_SYNC' });
        }
      })
    : () => {};

  // Supabase Realtime: lắng nghe thay đổi trực tiếp qua WebSocket (mặc định notifications & result_discussions, có kiểm tra RLS theo JWT)
  let realtimeSyncTimer = null;
  let pendingBadgeRefresh = false;
  const pendingRealtimeTables = new Set();
  let unsubscribeRealtime = () => {};
  const handleVisibilityRefresh = () => {
    if (document.visibilityState === 'visible') {
      refreshUnreadBadge(container, currentUser).catch(() => {});
    }
  };
  if (container.dataSourceMode === 'supabase' && session?.accessToken) {
    const subscribedTables = Array.isArray(realtimeTables) && realtimeTables.length > 0
      ? [...new Set(realtimeTables)]
      : ['notifications', 'result_discussions'];
    realtimeClient = new SupabaseRealtimeClient({
      url: container.config.supabase?.url,
      anonKey: container.config.supabase?.anonKey,
      accessToken: session.accessToken,
      tables: subscribedTables,
    });
    if (realtimeClient.isSupported) {
      unsubscribeRealtime = realtimeClient.onChange((evt) => {
        if (
          evt.table === 'notifications' &&
          evt.changeType === 'INSERT' &&
          evt.record?.recipient_id === currentUser.id &&
          evt.record?.sender_id !== currentUser.id
        ) {
          showToast(`Thông báo mới: ${evt.record?.title || 'Bạn có thông báo học tập mới.'}`, 'info');
        }
        if (evt.table) pendingRealtimeTables.add(evt.table);
        if (evt.table === 'notifications') pendingBadgeRefresh = true;
        if (realtimeSyncTimer) clearTimeout(realtimeSyncTimer);
        realtimeSyncTimer = setTimeout(async () => {
          realtimeSyncTimer = null;
          const shouldRefreshBadge = pendingBadgeRefresh;
          const tablesBatch = [...pendingRealtimeTables];
          pendingBadgeRefresh = false;
          pendingRealtimeTables.clear();
          try {
            if (shouldRefreshBadge) {
              await refreshUnreadBadge(container, currentUser);
            }
            if (typeof onEventSync === 'function') {
              await onEventSync({ type: 'REALTIME_SYNC', ...evt, tables: tablesBatch });
            }
          } catch (err) {
            console.error('[RealtimeSync]', err);
          }
        }, 80);
      });
      realtimeClient.connect();
      document.addEventListener('visibilitychange', handleVisibilityRefresh);
    }
  }

  window.addEventListener(
    'beforeunload',
    () => {
      if (realtimeSyncTimer) clearTimeout(realtimeSyncTimer);
      unsubscribe();
      unsubscribeExternalSync();
      unsubscribeRealtime();
      document.removeEventListener('visibilitychange', handleVisibilityRefresh);
      realtimeClient?.close();
      container.dataStore?.close();
    },
    { once: true }
  );

  return { container, currentUser, currentUserEntity };
}

async function refreshUnreadBadge(container, currentUser) {
  const badge = document.getElementById('nav-unread-badge');
  if (!badge) return;
  const count = await container.services.notificationService.getUnreadCount(currentUser);
  badge.textContent = String(count);
  badge.classList.toggle('hidden', count === 0);
}

async function renderAppHeader(container, currentUser, activeNavKey, preloadedUnread = null) {
  const host = document.getElementById('app-header');
  if (!host) return;

  const roleMeta = ROLE_LABELS[currentUser.role] || { label: currentUser.role, icon: 'person' };
  const visibleGroups = NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items
      .filter((it) => it.roles.includes(currentUser.role))
      .map((it) =>
        it.key === 'classes' && currentUser.role !== UserRole.ADMIN
          ? { ...it, label: 'Lớp học của tôi' }
          : it
      ),
  })).filter((g) => g.items.length > 0);

  let activeGroup = visibleGroups.find((g) => g.items.some((it) => it.key === activeNavKey)) || visibleGroups[0];
  const unread =
    typeof preloadedUnread === 'number'
      ? preloadedUnread
      : await container.services.notificationService.getUnreadCount(currentUser);

  const primaryTabsHtml = visibleGroups
    .map((g) => {
      const isGroupActive = g.id === activeGroup?.id;
      const cls = isGroupActive
        ? 'whitespace-nowrap shrink-0 px-3 py-gutter-sm rounded bg-light-surface-container-low text-light-primary font-label text-label-lg inline-flex items-center gap-1'
        : 'whitespace-nowrap shrink-0 px-3 py-gutter-sm rounded text-light-on-surface-variant hover:bg-light-surface-container-low hover:text-light-on-surface font-label text-label-lg transition-colors duration-state-change ease-state-change inline-flex items-center gap-1';

      const dropdownItemsHtml = g.items
        .map((item) => {
          const isCurrent = item.key === activeNavKey;
          const itemCls = isCurrent
            ? 'flex items-center justify-between gap-2 px-3 py-2.5 bg-light-surface-container-low text-light-primary font-label text-label-sm border-l-2 border-light-primary'
            : 'flex items-center justify-between gap-2 px-3 py-2.5 text-light-on-surface hover:bg-light-surface-container-low hover:text-light-primary font-label text-label-sm transition-colors';
          const notifMini =
            item.key === 'notifications' && unread > 0
              ? `<span class="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-light-primary text-light-on-primary font-mono text-[12px]">${unread}</span>`
              : '';
          return `<a href="${item.href}" ${isCurrent ? 'aria-current="page"' : ''} class="${itemCls}"><span>${escapeHtml(item.label)}</span>${notifMini}</a>`;
        })
        .join('');

      return `
        <div class="relative group" data-nav-group="${escapeHtml(g.id)}">
          <button type="button" data-nav-toggle="${escapeHtml(g.id)}" aria-expanded="false" aria-haspopup="true" class="${cls}">
            <span>${escapeHtml(g.label)}</span>
            <span class="material-symbols-outlined text-[16px] transition-transform duration-150" aria-hidden="true">expand_more</span>
          </button>
          <div data-nav-menu="${escapeHtml(g.id)}" class="hidden absolute left-0 top-full pt-1.5 z-30 min-w-[228px]">
            <div class="rounded bg-light-surface-container-lowest border border-light-outline-variant shadow-[0_6px_18px_rgba(13,17,18,0.08)] py-1.5 flex flex-col">
              <div class="px-3 py-1.5 border-b border-light-outline-variant font-label text-label-sm text-light-on-surface-variant">${escapeHtml(g.label)}</div>
              ${dropdownItemsHtml}
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  const mobileDrawerHtml = visibleGroups
    .map((g) => {
      const links = g.items
        .map((item) => {
          const isCurrent = item.key === activeNavKey;
          return `<a href="${item.href}" ${isCurrent ? 'aria-current="page"' : ''} class="px-3 py-2 rounded font-label text-label-sm ${isCurrent ? 'bg-light-primary text-light-on-primary' : 'bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface'}">${escapeHtml(item.label)}</a>`;
        })
        .join('');
      return `
        <div class="flex flex-col gap-1.5">
          <span class="font-label text-label-sm text-light-on-surface-variant">${escapeHtml(g.label)}</span>
          <div class="flex flex-wrap gap-1.5">${links}</div>
        </div>
      `;
    })
    .join('');

  const mainEl = document.querySelector('main');
  if (mainEl) {
    if (!mainEl.id) mainEl.id = 'main-content';
    if (!mainEl.hasAttribute('tabindex')) mainEl.setAttribute('tabindex', '-1');
  }

  const isMockMode = Boolean(container.dataStore);
  const resetBtnDesktopHtml = isMockMode
    ? `<button id="btn-reset-mock" type="button" title="Khôi phục dữ liệu mẫu ban đầu" class="hidden xl:inline-flex items-center gap-1 px-gutter-sm py-gutter-xs rounded bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface-variant hover:bg-light-surface-container-low font-label text-label-sm whitespace-nowrap">
          <span class="material-symbols-outlined text-[16px]" aria-hidden="true">restart_alt</span>
          <span>Khôi phục mẫu</span>
        </button>`
    : '';
  const resetBtnMobileHtml = isMockMode
    ? `<button type="button" id="btn-reset-mock-mobile" class="px-3 py-1.5 rounded bg-light-surface-container-lowest border border-light-outline-variant font-label text-label-sm">Khôi phục mẫu</button>`
    : '';

  host.className = 'sticky top-0 z-20 bg-light-surface-container-lowest border-b border-light-outline-variant print:hidden';
  host.innerHTML = `
    <a href="#main-content" class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-3 focus:py-2 focus:rounded focus:bg-light-primary focus:text-light-on-primary font-label text-label-sm">Chuyển nhanh đến nội dung chính</a>
    <div class="max-w-6xl mx-auto px-4 sm:px-gutter-lg h-16 flex items-center justify-between gap-2 sm:gap-gutter-md">
      <div class="flex items-center gap-2 lg:gap-gutter-md min-w-0">
        <button id="btn-mobile-menu" type="button" aria-expanded="false" aria-controls="mobile-nav-drawer" aria-label="Mở menu điều hướng" class="lg:hidden inline-flex items-center justify-center w-10 h-10 rounded border border-light-outline-variant text-light-on-surface hover:bg-light-surface-container-low shrink-0">
          <span class="material-symbols-outlined text-[20px]" aria-hidden="true">menu</span>
        </button>
        <a href="${visibleGroups[0]?.items[0]?.href || 'f1.2.1-courses.html'}" class="flex items-center gap-gutter-sm shrink-0">
          <div class="w-8 h-8 rounded bg-light-primary text-light-on-primary flex items-center justify-center">
            <span class="material-symbols-outlined text-[18px]" aria-hidden="true">menu_book</span>
          </div>
          <span class="font-title text-title-md text-light-on-surface whitespace-nowrap">LexisEdu LMS</span>
        </a>
        <nav aria-label="Nhánh chức năng chính" class="hidden lg:flex items-center gap-0.5">
          ${primaryTabsHtml}
        </nav>
      </div>
      <div class="flex items-center gap-1.5 sm:gap-gutter-sm shrink-0">
        <a href="f1.5.1-notifications.html" aria-label="Hộp thông báo học tập" title="Hộp thông báo học tập" class="relative inline-flex items-center justify-center w-10 h-10 rounded bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface-variant hover:bg-light-surface-container-low hover:text-light-primary">
          <span class="material-symbols-outlined text-[18px]" aria-hidden="true">notifications</span>
          <span id="nav-unread-badge" class="${unread === 0 ? 'hidden ' : ''}absolute -top-1 -right-1 inline-flex items-center justify-center min-w-[20px] h-5 px-1 rounded-full bg-light-primary text-light-on-primary font-mono text-[12px] leading-none">${unread}</span>
        </a>
        ${resetBtnDesktopHtml}
        <a href="f1.1.3-profile.html" data-header-user-link title="${escapeHtml(currentUser.fullName)} · ${escapeHtml(roleMeta.label)}" class="flex items-center gap-gutter-xs px-2.5 sm:px-3 py-1.5 rounded-full bg-light-surface-container-low border border-light-outline-variant hover:border-light-primary whitespace-nowrap max-w-[190px]">
          <span class="material-symbols-outlined text-[16px] text-light-primary shrink-0" aria-hidden="true">${roleMeta.icon}</span>
          <span data-header-user-name class="hidden sm:inline font-label text-label-sm text-light-on-surface truncate">${escapeHtml(currentUser.fullName)} · ${escapeHtml(roleMeta.label)}</span>
        </a>
        <button id="btn-logout" type="button" aria-label="Đăng xuất khỏi hệ thống" title="Đăng xuất" class="inline-flex items-center justify-center w-10 h-10 rounded bg-light-surface-container-lowest text-light-on-surface-variant border border-light-outline-variant hover:bg-light-surface-container-low hover:text-light-on-surface">
          <span class="material-symbols-outlined text-[18px]" aria-hidden="true">logout</span>
        </button>
      </div>
    </div>
    <div id="mobile-nav-drawer" class="hidden lg:hidden bg-light-surface-container-low border-t border-light-outline-variant px-4 py-3 flex flex-col gap-3 max-h-[75vh] overflow-y-auto">
      ${mobileDrawerHtml}
      <div class="pt-2 border-t border-light-outline-variant flex items-center justify-between gap-2">
        <span data-header-user-name class="font-body text-body-md text-light-on-surface-variant truncate">${escapeHtml(currentUser.fullName)} · ${escapeHtml(roleMeta.label)}</span>
        ${resetBtnMobileHtml}
      </div>
    </div>
  `;

  // Hỗ trợ click / phím Escape để mở/đóng menu con (ưu tiên trạng thái dismiss khi vẫn hover/focus)
  host._lexisHeaderAbort?.abort();
  const headerAbort = new AbortController();
  host._lexisHeaderAbort = headerAbort;
  const { signal } = headerAbort;

  const closeAllDropdowns = ({ dismissHovered = false, restoreFocus = false } = {}) => {
    host.querySelectorAll('[data-nav-group]').forEach((group) => {
      const wasOpen = group.dataset.open === 'true';
      const menu = group.querySelector('[data-nav-menu]');
      const toggle = group.querySelector('[data-nav-toggle]');
      const hasFocusInside = group.contains(document.activeElement);
      const isHovered = group.matches(':hover');
      group.removeAttribute('data-open');
      menu?.classList.add('hidden');
      toggle?.setAttribute('aria-expanded', 'false');
      if (dismissHovered && (isHovered || hasFocusInside || wasOpen)) {
        group.dataset.dismissed = 'true';
      }
      if (restoreFocus && hasFocusInside && document.activeElement !== toggle) {
        toggle?.focus();
      }
    });
  };
  host.querySelectorAll('[data-nav-group]').forEach((group) => {
    group.addEventListener('mouseleave', () => {
      delete group.dataset.dismissed;
    }, { signal });
    group.addEventListener('focusout', (e) => {
      if (!group.contains(e.relatedTarget)) {
        delete group.dataset.dismissed;
      }
    }, { signal });
  });
  host.querySelectorAll('[data-nav-toggle]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const group = btn.closest('[data-nav-group]');
      const menu = group?.querySelector('[data-nav-menu]');
      const isOpen = group?.dataset.open === 'true';
      closeAllDropdowns();
      if (!isOpen && group && menu) {
        delete group.dataset.dismissed;
        group.dataset.open = 'true';
        menu.classList.remove('hidden');
        btn.setAttribute('aria-expanded', 'true');
      } else if (group) {
        group.dataset.dismissed = 'true';
      }
    }, { signal });
  });
  document.addEventListener('click', () => closeAllDropdowns({ dismissHovered: true }), { signal });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllDropdowns({ dismissHovered: true, restoreFocus: true });
  }, { signal });
  window.addEventListener('beforeunload', () => headerAbort.abort(), { once: true });

  const mobileBtn = document.getElementById('btn-mobile-menu');
  const mobileDrawer = document.getElementById('mobile-nav-drawer');
  mobileBtn?.addEventListener('click', () => {
    const isHidden = mobileDrawer.classList.toggle('hidden');
    mobileBtn.setAttribute('aria-expanded', String(!isHidden));
  });

  const resetAction = () => {
    if (!container.dataStore) return;
    container.dataStore.resetToSeed();
    showToast('Đã khôi phục dữ liệu mẫu ban đầu.', 'success');
    setTimeout(() => window.location.reload(), 400);
  };

  document.getElementById('btn-logout')?.addEventListener('click', async () => {
    try {
      await container.services.authService.logout?.();
    } catch {
      // Vẫn xóa phiên cục bộ ngay cả khi máy chủ không phản hồi
    } finally {
      clearSession(container.config.session.storageKey);
      window.location.href = '../index.html';
    }
  });

  document.getElementById('btn-reset-mock')?.addEventListener('click', resetAction);
  document.getElementById('btn-reset-mock-mobile')?.addEventListener('click', resetAction);
}
