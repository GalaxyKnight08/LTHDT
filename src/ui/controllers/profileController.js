import { BaseUser } from '../../domain/entities/BaseUser.js';
import { UserRole } from '../../domain/enums/LmsEnums.js';
import {
  bootstrapProtectedPage,
  clearFieldErrors,
  formatDateVN,
  formatRoleLabel,
  formatStatusLabel,
  loadSession,
  runPageInit,
  saveSession,
  setFieldError,
  updateHeaderUserDisplay,
  withButtonBusy,
} from '../shared/appShell.js';
import { showToast } from '../shared/toast.js';

function validateFullNameInline(val) {
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return 'Họ và tên không được để trống.';
  if (trimmed.length < 2) return 'Họ và tên phải có ít nhất 2 ký tự.';
  return '';
}

function validatePhoneInline(val) {
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return 'Số điện thoại đăng nhập không được để trống.';
  try {
    BaseUser.validatePhone(trimmed);
    return '';
  } catch (err) {
    return err.message || 'Số điện thoại phải gồm 10–11 chữ số và bắt đầu bằng số 0.';
  }
}

async function init() {
  const ctx = await bootstrapProtectedPage({ activeNavKey: 'profile' });
  if (!ctx) return;

  const { container } = ctx;
  let currentUser = ctx.currentUser;
  const { authService } = container.services;

  const emailEl = document.getElementById('profile-email');
  const roleEl = document.getElementById('profile-role');
  const nameEl = document.getElementById('profile-fullname');
  const nameErrEl = document.getElementById('err-profile-fullname');
  const phoneEl = document.getElementById('profile-phone');
  const phoneErrEl = document.getElementById('err-profile-phone');
  const metaEl = document.getElementById('profile-meta');

  const pwdCurrentEl = document.getElementById('pwd-current');
  const pwdCurrentErrEl = document.getElementById('err-pwd-current');
  const pwdNewEl = document.getElementById('pwd-new');
  const pwdNewErrEl = document.getElementById('err-pwd-new');
  const pwdConfirmEl = document.getElementById('pwd-confirm');
  const pwdConfirmErrEl = document.getElementById('err-pwd-confirm');

  emailEl.value = currentUser.email;
  roleEl.value = formatRoleLabel(currentUser.role);
  nameEl.value = currentUser.fullName;
  phoneEl.value = currentUser.phone || '';
  metaEl.textContent = `Ngày tham gia: ${formatDateVN(currentUser.createdAt)} · Trạng thái: ${formatStatusLabel(currentUser.status)}`;

  nameEl?.addEventListener('input', () => setFieldError(nameEl, nameErrEl, validateFullNameInline(nameEl.value)));
  phoneEl?.addEventListener('input', () => {
    setFieldError(phoneEl, phoneErrEl, validatePhoneInline(phoneEl.value));
    try {
      emailEl.value = authService.buildAuthEmail(phoneEl.value);
    } catch {
      emailEl.value = currentUser.email;
    }
  });

  pwdCurrentEl?.addEventListener('input', () => {
    setFieldError(pwdCurrentEl, pwdCurrentErrEl, pwdCurrentEl.value ? '' : 'Vui lòng nhập mật khẩu hiện tại.');
    if (pwdNewEl.value) validateNewPwdGroup();
  });
  const validateNewPwdGroup = () => {
    const cur = pwdCurrentEl.value;
    const next = pwdNewEl.value;
    const confirm = pwdConfirmEl.value;
    let newErr = '';
    if (!next) newErr = 'Vui lòng nhập mật khẩu mới.';
    else if (next.length < 8) newErr = 'Mật khẩu mới phải có tối thiểu 8 ký tự.';
    else if (cur && next === cur) newErr = 'Mật khẩu mới phải khác mật khẩu hiện tại.';
    setFieldError(pwdNewEl, pwdNewErrEl, newErr);

    const confirmErr =
      confirm && confirm !== next ? 'Mật khẩu xác nhận không khớp.' : '';
    setFieldError(pwdConfirmEl, pwdConfirmErrEl, confirmErr);
  };
  pwdNewEl?.addEventListener('input', validateNewPwdGroup);
  pwdConfirmEl?.addEventListener('input', validateNewPwdGroup);

  const profileForm = document.getElementById('profile-form');
  profileForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nameMsg = validateFullNameInline(nameEl.value);
    const phoneMsg = validatePhoneInline(phoneEl.value);
    setFieldError(nameEl, nameErrEl, nameMsg);
    setFieldError(phoneEl, phoneErrEl, phoneMsg);
    if (nameMsg || phoneMsg) {
      (nameMsg ? nameEl : phoneEl).focus();
      return;
    }

    const submitBtn = profileForm.querySelector('button[type="submit"]');
    await withButtonBusy(submitBtn, 'Đang lưu...', async () => {
      try {
        const updated = await authService.updatePersonalProfile(currentUser.id, {
          fullName: nameEl.value,
          phone: phoneEl.value,
        });
        const existingSession = loadSession(container.config.session.storageKey);
        if (existingSession) {
          saveSession({ ...existingSession, user: updated }, container.config.session.storageKey);
        }
        currentUser = updated;
        clearFieldErrors([
          [nameEl, nameErrEl],
          [phoneEl, phoneErrEl],
        ]);
        emailEl.value = updated.email;
        nameEl.value = updated.fullName;
        phoneEl.value = updated.phone || '';
        metaEl.textContent = `Ngày tham gia: ${formatDateVN(updated.createdAt)} · Trạng thái: ${formatStatusLabel(updated.status)}`;
        updateHeaderUserDisplay(updated);
        showToast(`Đã cập nhật hồ sơ của ${updated.fullName} (${updated.phone}).`, 'success');
      } catch (err) {
        const msg = err.message || 'Không cập nhật được hồ sơ.';
        if (/số điện thoại|điện thoại|trùng|tồn tại|sử dụng/i.test(msg)) {
          setFieldError(phoneEl, phoneErrEl, msg);
          phoneEl.focus();
        } else if (/họ và tên|tên/i.test(msg)) {
          setFieldError(nameEl, nameErrEl, msg);
          nameEl.focus();
        } else {
          showToast(msg, 'error');
        }
      }
    });
  });

  const pwdForm = document.getElementById('password-form');
  pwdForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const curErr = pwdCurrentEl.value ? '' : 'Vui lòng nhập mật khẩu hiện tại.';
    let newErr = '';
    if (!pwdNewEl.value) newErr = 'Vui lòng nhập mật khẩu mới.';
    else if (pwdNewEl.value.length < 8) newErr = 'Mật khẩu mới phải có tối thiểu 8 ký tự.';
    else if (pwdCurrentEl.value && pwdNewEl.value === pwdCurrentEl.value) {
      newErr = 'Mật khẩu mới phải khác mật khẩu hiện tại.';
    }
    const confirmErr = !pwdConfirmEl.value
      ? 'Vui lòng xác nhận mật khẩu mới.'
      : pwdConfirmEl.value !== pwdNewEl.value
        ? 'Mật khẩu xác nhận không khớp.'
        : '';

    setFieldError(pwdCurrentEl, pwdCurrentErrEl, curErr);
    setFieldError(pwdNewEl, pwdNewErrEl, newErr);
    setFieldError(pwdConfirmEl, pwdConfirmErrEl, confirmErr);
    if (curErr || newErr || confirmErr) {
      (curErr ? pwdCurrentEl : newErr ? pwdNewEl : pwdConfirmEl).focus();
      return;
    }

    const submitBtn = pwdForm.querySelector('button[type="submit"]');
    await withButtonBusy(submitBtn, 'Đang cập nhật...', async () => {
      try {
        await authService.changePassword(
          currentUser.id,
          pwdCurrentEl.value,
          pwdNewEl.value,
          pwdConfirmEl.value
        );
        pwdForm.reset();
        clearFieldErrors([
          [pwdCurrentEl, pwdCurrentErrEl],
          [pwdNewEl, pwdNewErrEl],
          [pwdConfirmEl, pwdConfirmErrEl],
        ]);
        showToast('Đổi mật khẩu thành công.', 'success');
      } catch (err) {
        const msg = err.message || 'Không đổi được mật khẩu.';
        if (/khác mật khẩu|chưa đủ mạnh|tối thiểu 8|mật khẩu mới/i.test(msg)) {
          setFieldError(pwdNewEl, pwdNewErrEl, msg);
          pwdNewEl.focus();
        } else if (/xác nhận/i.test(msg)) {
          setFieldError(pwdConfirmEl, pwdConfirmErrEl, msg);
          pwdConfirmEl.focus();
        } else if (/hiện tại/i.test(msg)) {
          setFieldError(pwdCurrentEl, pwdCurrentErrEl, msg);
          pwdCurrentEl.focus();
        } else {
          showToast(msg, 'error');
        }
      }
    });
  });

  // Công tắc Xác thực 2 lớp (TOTP) dành riêng cho tài khoản ADMIN
  const mfaCard = document.getElementById('mfa-card');
  if (currentUser.role === UserRole.ADMIN && mfaCard && typeof authService.getMfaStatus === 'function') {
    mfaCard.classList.remove('hidden');
    const statusBadge = document.getElementById('mfa-status-badge');
    const modeNote = document.getElementById('mfa-mode-note');
    const switchEl = document.getElementById('mfa-toggle-switch');
    const switchLabel = document.getElementById('mfa-switch-label');
    const setupPanel = document.getElementById('mfa-setup-panel');
    const qrImg = document.getElementById('mfa-qr-img');
    const qrFallback = document.getElementById('mfa-qr-fallback');
    const secretEl = document.getElementById('mfa-secret');
    const copySecretBtn = document.getElementById('btn-mfa-copy-secret');
    const setupForm = document.getElementById('mfa-setup-form');
    const setupCodeEl = document.getElementById('mfa-setup-code');
    const setupCodeErr = document.getElementById('err-mfa-setup-code');
    const cancelSetupBtn = document.getElementById('btn-mfa-cancel-setup');
    const disableForm = document.getElementById('mfa-disable-form');
    const disableCodeEl = document.getElementById('mfa-disable-code');
    const disableCodeErr = document.getElementById('err-mfa-disable-code');
    const cancelDisableBtn = document.getElementById('btn-mfa-cancel-disable');

    if (modeNote && container.dataSourceMode === 'mock') {
      modeNote.textContent = 'Chế độ dữ liệu mẫu: mã OTP giả lập là 123456 (chỉ áp dụng trong phiên trang hiện tại).';
      modeNote.classList.remove('hidden');
    }
    if (qrFallback && container.dataSourceMode === 'mock') {
      qrFallback.innerHTML = 'Chế độ dữ liệu mẫu không sinh ảnh QR. Nhập mã OTP mẫu <strong class="font-mono text-mono-md">123456</strong> để thử bật.';
    }

    let mfaEnabled = false;
    let activeFactorId = null;
    let pendingFactorId = null;
    let mfaBusy = false;

    const persistMfaTokens = (res) => {
      if (!res?.accessToken) return;
      const existingSession = loadSession(container.config.session.storageKey);
      if (!existingSession) return;
      saveSession(
        {
          ...existingSession,
          accessToken: res.accessToken,
          refreshToken: res.refreshToken ?? existingSession.refreshToken ?? null,
          expiresAt: res.expiresAt ?? existingSession.expiresAt,
          aal: res.aal ?? existingSession.aal ?? 'aal1',
        },
        container.config.session.storageKey
      );
    };

    const renderMfaState = () => {
      switchEl?.setAttribute('aria-checked', String(mfaEnabled));
      if (switchLabel) switchLabel.textContent = mfaEnabled ? 'Đang bật' : 'Đang tắt';
      if (statusBadge) {
        statusBadge.textContent = mfaEnabled ? 'Đang bảo vệ (OTP)' : 'Đang tắt · Đăng nhập 1 bước';
        statusBadge.classList.toggle('bg-light-secondary-container', mfaEnabled);
        statusBadge.classList.toggle('text-light-on-secondary-container', mfaEnabled);
        statusBadge.classList.toggle('bg-light-surface-container-high', !mfaEnabled);
        statusBadge.classList.toggle('text-light-on-surface-variant', !mfaEnabled);
      }
    };

    const hideSetupPanel = () => {
      setupPanel?.classList.add('hidden');
      if (setupCodeEl) setupCodeEl.value = '';
      setFieldError(setupCodeEl, setupCodeErr, '');
      if (qrImg) {
        qrImg.src = '';
        qrImg.classList.add('hidden');
      }
      qrFallback?.classList.add('hidden');
    };

    const hideDisableForm = () => {
      disableForm?.classList.add('hidden');
      if (disableCodeEl) disableCodeEl.value = '';
      setFieldError(disableCodeEl, disableCodeErr, '');
    };

    const sanitizeOtpInput = (inputEl, errEl) => {
      if (!inputEl) return;
      inputEl.value = inputEl.value.replace(/\D/g, '').slice(0, 6);
      if (inputEl.value.length === 6) setFieldError(inputEl, errEl, '');
    };

    setupCodeEl?.addEventListener('input', () => sanitizeOtpInput(setupCodeEl, setupCodeErr));
    disableCodeEl?.addEventListener('input', () => sanitizeOtpInput(disableCodeEl, disableCodeErr));

    try {
      const status = await authService.getMfaStatus(currentUser.id);
      mfaEnabled = Boolean(status?.enabled);
      activeFactorId = status?.factorId ?? null;
      renderMfaState();
    } catch (err) {
      if (statusBadge) statusBadge.textContent = 'Không kiểm tra được trạng thái MFA';
      showToast(err.message || 'Không kiểm tra được trạng thái xác thực 2 lớp.', 'error');
    }

    const cancelPendingSetup = async () => {
      const factorToCancel = pendingFactorId;
      pendingFactorId = null;
      hideSetupPanel();
      if (factorToCancel && typeof authService.cancelPendingMfaEnroll === 'function') {
        await authService.cancelPendingMfaEnroll(factorToCancel);
      }
      renderMfaState();
    };

    switchEl?.addEventListener('click', async () => {
      if (mfaBusy) return;
      if (mfaEnabled) {
        hideSetupPanel();
        const willShow = disableForm?.classList.contains('hidden');
        if (willShow) {
          disableForm?.classList.remove('hidden');
          disableCodeEl?.focus();
        } else {
          hideDisableForm();
        }
        return;
      }

      if (pendingFactorId) {
        mfaBusy = true;
        switchEl.disabled = true;
        try {
          await cancelPendingSetup();
        } finally {
          mfaBusy = false;
          switchEl.disabled = false;
        }
        return;
      }

      mfaBusy = true;
      switchEl.disabled = true;
      if (switchLabel) switchLabel.textContent = 'Đang tạo mã…';
      try {
        const enrolled = await authService.enrollMfa({
          actorId: currentUser.id,
          friendlyName: 'LexisEdu Admin',
        });
        pendingFactorId = enrolled.factorId;
        if (secretEl) secretEl.textContent = enrolled.secret || '';
        if (enrolled.qrCodeUrl && qrImg) {
          qrImg.src = enrolled.qrCodeUrl;
          qrImg.classList.remove('hidden');
          qrFallback?.classList.add('hidden');
        } else {
          qrImg?.classList.add('hidden');
          qrFallback?.classList.remove('hidden');
        }
        hideDisableForm();
        setupPanel?.classList.remove('hidden');
        if (switchLabel) switchLabel.textContent = 'Chờ xác nhận OTP';
        setupCodeEl?.focus();
      } catch (err) {
        renderMfaState();
        showToast(err.message || 'Không khởi tạo được xác thực 2 lớp TOTP.', 'error');
      } finally {
        mfaBusy = false;
        switchEl.disabled = false;
      }
    });

    copySecretBtn?.addEventListener('click', async () => {
      const secret = secretEl?.textContent?.trim();
      if (!secret) return;
      try {
        await navigator.clipboard.writeText(secret);
        showToast('Đã sao chép khóa bí mật TOTP.', 'success');
      } catch {
        showToast('Không tự sao chép được. Vui lòng bôi đen khóa bí mật để sao chép.', 'info');
      }
    });

    cancelSetupBtn?.addEventListener('click', async () => {
      if (mfaBusy) return;
      mfaBusy = true;
      cancelSetupBtn.disabled = true;
      try {
        await cancelPendingSetup();
        showToast('Đã hủy thiết lập xác thực 2 lớp.', 'info');
      } finally {
        mfaBusy = false;
        cancelSetupBtn.disabled = false;
      }
    });

    setupForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!pendingFactorId) return;
      const digits = String(setupCodeEl?.value ?? '').replace(/\s+/g, '');
      if (!/^\d{6}$/.test(digits)) {
        setFieldError(setupCodeEl, setupCodeErr, 'Mã xác thực OTP phải gồm đúng 6 chữ số.');
        setupCodeEl?.focus();
        return;
      }
      setFieldError(setupCodeEl, setupCodeErr, '');
      const confirmBtn = document.getElementById('btn-mfa-confirm-setup');
      await withButtonBusy(confirmBtn, 'Đang kích hoạt…', async () => {
        try {
          const res = await authService.verifyMfaSetup({
            actorId: currentUser.id,
            factorId: pendingFactorId,
            code: digits,
          });
          persistMfaTokens(res);
          mfaEnabled = true;
          activeFactorId = res.factorId;
          pendingFactorId = null;
          hideSetupPanel();
          renderMfaState();
          showToast('Đã bật xác thực 2 lớp (TOTP) cho tài khoản Admin.', 'success');
        } catch (err) {
          const msg = err.message || 'Không xác minh được mã OTP.';
          setFieldError(setupCodeEl, setupCodeErr, msg);
          setupCodeEl?.focus();
        }
      });
    });

    cancelDisableBtn?.addEventListener('click', () => {
      hideDisableForm();
    });

    disableForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activeFactorId) return;
      const digits = String(disableCodeEl?.value ?? '').replace(/\s+/g, '');
      if (!/^\d{6}$/.test(digits)) {
        setFieldError(disableCodeEl, disableCodeErr, 'Mã xác thực OTP phải gồm đúng 6 chữ số.');
        disableCodeEl?.focus();
        return;
      }
      setFieldError(disableCodeEl, disableCodeErr, '');
      const confirmBtn = document.getElementById('btn-mfa-confirm-disable');
      await withButtonBusy(confirmBtn, 'Đang tắt…', async () => {
        try {
          const res = await authService.disableMfa({
            actorId: currentUser.id,
            factorId: activeFactorId,
            code: digits,
          });
          persistMfaTokens(res);
          mfaEnabled = false;
          activeFactorId = null;
          hideDisableForm();
          renderMfaState();
          showToast('Đã tắt xác thực 2 lớp. Tài khoản Admin có thể đăng nhập lại chỉ bằng SĐT + mật khẩu.', 'success');
        } catch (err) {
          const msg = err.message || 'Không tắt được xác thực 2 lớp.';
          setFieldError(disableCodeEl, disableCodeErr, msg);
          disableCodeEl?.focus();
        }
      });
    });
  }
}

runPageInit(init);
