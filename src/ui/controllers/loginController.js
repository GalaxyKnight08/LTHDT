import { APP_CONFIG } from '../../../config/app.config.js';
import { createAppContainer } from '../../appContainer.js';
import { clearSession, loadSession, runPageInit, saveSession, setFieldError, withButtonBusy } from '../shared/appShell.js';
import { showToast } from '../shared/toast.js';

const DEMO_ACCOUNTS = {
  admin: { phone: '0901234001', roleLabel: 'Admin' },
  teacher: { phone: '0901234011', roleLabel: 'Giảng viên' },
  student: { phone: '0987654001', roleLabel: 'Học viên' },
};

async function initLoginPage() {
  const storageKey = APP_CONFIG.session.storageKey;
  const existing = loadSession(storageKey);
  const container = createAppContainer({
    accessToken: existing?.accessToken ?? null,
    refreshToken: existing?.refreshToken ?? null,
    onSessionRefreshed: (authData) => {
      if (!existing || !authData?.access_token) return;
      saveSession(
        {
          ...existing,
          accessToken: authData.access_token,
          refreshToken: authData.refresh_token ?? existing.refreshToken ?? null,
          expiresAt: authData.expires_at
            ? new Date(authData.expires_at * 1000).toISOString()
            : new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        },
        storageKey
      );
    },
    onSessionExpired: () => clearSession(storageKey),
  });
  const { authService } = container.services;

  // Nếu còn phiên hợp lệ thì tự điều hướng thẳng vào trang mặc định theo vai trò
  if (existing && !authService.isSessionExpired(existing)) {
    try {
      const user = await container.repos.users.findById(existing.user.id);
      if (user && user.isActive()) {
        window.location.href = user.getDefaultLandingRoute();
        return;
      }
    } catch {
      clearSession(storageKey);
    }
  }

  const isSupabase = container.dataSourceMode === 'supabase';
  const modeBadgeText = document.getElementById('mode-badge-text');
  const demoHintText = document.getElementById('demo-hint-text');
  const footerModeText = document.getElementById('footer-mode-text');
  if (modeBadgeText) {
    modeBadgeText.textContent = isSupabase
      ? 'Kết nối trực tuyến'
      : 'Chế độ dữ liệu mẫu';
  }
  const simExpiredBtn = document.getElementById('btn-sim-expired');
  if (simExpiredBtn) {
    simExpiredBtn.classList.toggle('hidden', isSupabase);
  }
  if (demoHintText && !isSupabase) {
    demoHintText.innerHTML = 'Chọn nhanh tài khoản mẫu (Mật khẩu: <code class="font-mono text-mono-md">Lexis@123456</code>)';
  }
  if (footerModeText && !isSupabase) {
    footerModeText.textContent = 'Mỗi tab đăng nhập 1 vai trò riêng (dữ liệu mẫu dùng chung cùng trình duyệt)';
  }

  const params = new URLSearchParams(window.location.search);
  const alertBox = document.getElementById('session-expired-alert');
  const alertTitle = document.getElementById('alert-title');
  const alertDesc = document.getElementById('alert-desc');

  if (params.get('expired') === '1' && alertBox) {
    alertBox.classList.remove('hidden');
  } else if (params.get('locked') === '1' && alertBox) {
    alertTitle.textContent = 'Tài khoản đã bị khóa';
    alertDesc.textContent = 'Tài khoản của bạn hiện không hoạt động. Vui lòng liên hệ Quản trị viên.';
    alertBox.classList.remove('hidden');
  }

  const phoneInput = document.getElementById('login-phone');
  const pwdInput = document.getElementById('login-password');
  const eyeBtn = document.getElementById('btn-toggle-pwd');
  const eyeIcon = document.getElementById('pwd-eye-icon');
  const routeText = document.getElementById('login-route-text');
  const form = document.getElementById('login-form');
  const mfaForm = document.getElementById('mfa-step-form');
  const mfaCodeInput = document.getElementById('mfa-code');
  const mfaCodeErr = document.getElementById('err-mfa-code');
  const mfaStepDesc = document.getElementById('mfa-step-desc');
  const mfaBackBtn = document.getElementById('btn-mfa-back');
  // Giữ phiên tạm aal1 hoàn toàn trong bộ nhớ JS — tuyệt đối không ghi sessionStorage trước khi qua OTP
  let pendingMfaSession = null;

  const showPasswordStep = () => {
    pendingMfaSession = null;
    mfaForm?.classList.add('hidden');
    form?.classList.remove('hidden');
    if (mfaCodeInput) mfaCodeInput.value = '';
    setFieldError(mfaCodeInput, mfaCodeErr, '');
  };

  eyeBtn?.addEventListener('click', () => {
    if (pwdInput.type === 'password') {
      pwdInput.type = 'text';
      eyeIcon.textContent = 'visibility_off';
    } else {
      pwdInput.type = 'password';
      eyeIcon.textContent = 'visibility';
    }
  });

  simExpiredBtn?.addEventListener('click', () => {
    alertTitle.textContent = 'Phiên đăng nhập đã hết hạn';
    alertDesc.textContent = 'Vui lòng đăng nhập lại để tiếp tục thao tác an toàn trên hệ thống.';
    alertBox?.classList.toggle('hidden');
  });

  ['admin', 'teacher', 'student'].forEach((roleKey) => {
    const btn = document.getElementById(`role-btn-${roleKey}`);
    btn?.addEventListener('click', () => {
      if (pendingMfaSession) showPasswordStep();
      phoneInput.value = DEMO_ACCOUNTS[roleKey].phone;
      if (container.dataSourceMode === 'mock') {
        pwdInput.value = 'Lexis@123456';
      } else {
        pwdInput.value = '';
        pwdInput.focus();
      }
      routeText.innerHTML = `Sẵn sàng điều hướng: <strong>${DEMO_ACCOUNTS[roleKey].roleLabel}</strong>`;
      ['admin', 'teacher', 'student'].forEach((k) => {
        const el = document.getElementById(`role-btn-${k}`);
        if (!el) return;
        if (k === roleKey) {
          el.classList.remove('bg-light-surface-container-lowest', 'border-light-outline-variant');
          el.classList.add('bg-light-surface-container-low', 'border-light-primary');
        } else {
          el.classList.remove('bg-light-surface-container-low', 'border-light-primary');
          el.classList.add('bg-light-surface-container-lowest', 'border-light-outline-variant');
        }
      });
    });
  });

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('btn-login-submit') || form.querySelector('button[type="submit"]');
    await withButtonBusy(submitBtn, 'Đang đăng nhập...', async () => {
      try {
        const session = await authService.login(phoneInput.value, pwdInput.value);
        if (session?.mfaRequired && session?.factorId) {
          pendingMfaSession = session;
          alertBox?.classList.add('hidden');
          form.classList.add('hidden');
          mfaForm?.classList.remove('hidden');
          if (mfaStepDesc) {
            mfaStepDesc.textContent = isSupabase
              ? `Tài khoản ${session.user.fullName} đang bật xác thực 2 lớp. Nhập mã OTP 6 chữ số từ Google Authenticator.`
              : `Chế độ dữ liệu mẫu: nhập mã OTP 123456 để hoàn tất đăng nhập cho ${session.user.fullName}.`;
          }
          setFieldError(mfaCodeInput, mfaCodeErr, '');
          if (mfaCodeInput) {
            mfaCodeInput.value = '';
            mfaCodeInput.focus();
          }
          return;
        }
        saveSession(session, container.config.session.storageKey);
        window.location.href = session.landingRoute;
      } catch (err) {
        showToast(err.message || 'Đăng nhập thất bại.', 'error');
      }
    });
  });

  mfaCodeInput?.addEventListener('input', () => {
    mfaCodeInput.value = mfaCodeInput.value.replace(/\D/g, '').slice(0, 6);
    if (mfaCodeInput.value.length === 6) {
      setFieldError(mfaCodeInput, mfaCodeErr, '');
    }
  });

  mfaBackBtn?.addEventListener('click', async () => {
    const hadSession = Boolean(pendingMfaSession);
    showPasswordStep();
    if (hadSession && typeof authService.logout === 'function') {
      try {
        await authService.logout();
      } catch {
        // bỏ qua lỗi mạng khi hủy phiên tạm aal1
      }
    }
    pwdInput?.focus();
  });

  mfaForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingMfaSession?.factorId) {
      showPasswordStep();
      showToast('Phiên xác thực đã hết hạn. Vui lòng nhập lại mật khẩu.', 'error');
      return;
    }
    const digits = String(mfaCodeInput?.value ?? '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(digits)) {
      setFieldError(mfaCodeInput, mfaCodeErr, 'Mã xác thực OTP phải gồm đúng 6 chữ số.');
      mfaCodeInput?.focus();
      return;
    }
    setFieldError(mfaCodeInput, mfaCodeErr, '');
    const verifyBtn = document.getElementById('btn-mfa-verify') || mfaForm.querySelector('button[type="submit"]');
    await withButtonBusy(verifyBtn, 'Đang xác minh...', async () => {
      try {
        const verifiedSession = await authService.verifyMfaLogin({
          factorId: pendingMfaSession.factorId,
          code: digits,
          pendingSession: pendingMfaSession,
        });
        pendingMfaSession = null;
        saveSession(verifiedSession, container.config.session.storageKey);
        window.location.href = verifiedSession.landingRoute;
      } catch (err) {
        const msg = err.message || 'Mã OTP không chính xác.';
        setFieldError(mfaCodeInput, mfaCodeErr, msg);
        mfaCodeInput?.focus();
      }
    });
  });
}

runPageInit(initLoginPage);
