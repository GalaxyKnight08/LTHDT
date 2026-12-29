import { BaseUser } from '../../domain/entities/BaseUser.js';
import { UserRole, UserStatus } from '../../domain/enums/LmsEnums.js';
import {
  bootstrapProtectedPage,
  clearFieldErrors,
  formatDateVN,
  formatRoleLabel,
  formatShortId,
  formatStatusLabel,
  runPageInit,
  setFieldError,
  withButtonBusy,
} from '../shared/appShell.js';
import { escapeHtml, showToast } from '../shared/toast.js';

function getUserFormErrorPairs() {
  return [
    [document.getElementById('input-phone'), document.getElementById('err-input-phone')],
    [document.getElementById('input-fullname'), document.getElementById('err-input-fullname')],
    [document.getElementById('input-role'), document.getElementById('err-input-role')],
    [document.getElementById('input-password'), document.getElementById('err-input-password')],
  ];
}

function getResetPwdErrorPairs() {
  return [
    [document.getElementById('reset-pwd-new'), document.getElementById('err-reset-pwd-new')],
    [document.getElementById('reset-pwd-confirm'), document.getElementById('err-reset-pwd-confirm')],
  ];
}

function validateUserPhone(val) {
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return 'Số điện thoại đăng nhập không được để trống.';
  try {
    BaseUser.validatePhone(trimmed);
    return '';
  } catch (err) {
    return err.message || 'Số điện thoại phải gồm 10–11 chữ số và bắt đầu bằng số 0.';
  }
}

function validateUserFullName(val) {
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return 'Họ và tên không được để trống.';
  if (trimmed.length < 2) return 'Họ và tên phải có ít nhất 2 ký tự.';
  return '';
}

function validateUserRole(roleVal) {
  if (!isCreateMode && selectedUserId === ctx?.currentUser?.id && roleVal !== UserRole.ADMIN) {
    return 'Không thể tự hạ vai trò Admin của chính bạn.';
  }
  return '';
}

function validateUserPassword(val) {
  if (!isCreateMode) return '';
  if (!val) return 'Mật khẩu khởi tạo không được để trống.';
  if (val.length < 8) return 'Mật khẩu khởi tạo phải tối thiểu 8 ký tự.';
  return '';
}

let ctx = null;
let selectedUserId = null;
let isCreateMode = false;
let isEditMode = false;

const ROLE_BADGE = {
  ADMIN: 'Admin',
  TEACHER: 'Giảng viên',
  STUDENT: 'Học viên',
};

async function renderList() {
  const search = document.getElementById('filter-search').value;
  const role = document.getElementById('filter-role').value;
  const status = document.getElementById('filter-status').value;

  const users = await ctx.container.services.userService.listUsers(ctx.currentUser, { search, role, status });
  const listHost = document.getElementById('users-list');
  document.getElementById('users-count').textContent = `${users.length} tài khoản`;

  if (users.length === 0) {
    listHost.innerHTML = `<div class="p-6 text-center font-body text-body-md text-light-on-surface-variant">Không có tài khoản nào khớp bộ lọc.</div>`;
    return;
  }

  if (!isCreateMode && (!selectedUserId || !users.some((u) => u.id === selectedUserId))) {
    selectedUserId = users[0].id;
  }

  listHost.innerHTML = users
    .map((u) => {
      const selected = !isCreateMode && u.id === selectedUserId;
      const statusBadge =
        u.status === UserStatus.ACTIVE
          ? `<span class="px-2 py-0.5 rounded-sm bg-light-surface-container-low text-light-primary font-label text-label-sm border border-light-outline-variant whitespace-nowrap">${escapeHtml(formatStatusLabel(u.status))}</span>`
          : `<span class="px-2 py-0.5 rounded-sm bg-light-error-container text-light-on-error-container font-label text-label-sm whitespace-nowrap">${escapeHtml(formatStatusLabel(u.status))}</span>`;
      return `
        <button type="button" data-user-id="${escapeHtml(u.id)}" class="w-full text-left p-gutter-md border-b border-light-outline-variant flex items-center justify-between gap-gutter-sm transition-colors duration-state-change ${
        selected ? 'bg-light-surface-container-low border-l-4 border-l-light-primary' : 'bg-light-surface-container-lowest hover:bg-light-surface-container-low'
      }">
          <div class="min-w-0">
            <div class="font-label text-label-lg text-light-on-surface truncate">${escapeHtml(u.fullName)}</div>
            <div class="font-mono text-[12px] text-light-on-surface-variant truncate">${escapeHtml(u.phone || u.email)}</div>
          </div>
          <div class="flex flex-col items-end gap-1 shrink-0">
            <span class="font-label text-label-sm text-light-on-surface">${escapeHtml(ROLE_BADGE[u.role] || formatRoleLabel(u.role))}</span>
            ${statusBadge}
          </div>
        </button>
      `;
    })
    .join('');

  listHost.querySelectorAll('button[data-user-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      isCreateMode = false;
      isEditMode = false;
      selectedUserId = btn.dataset.userId;
      renderList();
    });
  });

  if (!isCreateMode) await renderDetail(users);
}

async function renderDetail(prefetchedUsers = null) {
  const titleEl = document.getElementById('detail-title');
  const idBadge = document.getElementById('detail-id-badge');
  const emailInput = document.getElementById('input-email');
  const nameInput = document.getElementById('input-fullname');
  const roleSelect = document.getElementById('input-role');
  const phoneInput = document.getElementById('input-phone');
  const pwdGroup = document.getElementById('pwd-create-group');
  const pwdInput = document.getElementById('input-password');
  const lockBtn = document.getElementById('btn-toggle-lock');
  const editBtn = document.getElementById('btn-edit-user');
  const cancelBtn = document.getElementById('btn-cancel-user');
  const saveBtn = document.getElementById('btn-save-user');
  const metaText = document.getElementById('detail-meta');
  const resetSection = document.getElementById('reset-pwd-section');
  const resetSelfNote = document.getElementById('reset-pwd-self-note');
  const resetForm = document.getElementById('reset-pwd-form');
  clearFieldErrors(getUserFormErrorPairs());
  clearFieldErrors(getResetPwdErrorPairs());
  resetForm?.reset();

  if (isCreateMode) {
    titleEl.textContent = 'Cấp tài khoản người dùng mới';
    idBadge.textContent = 'MỚI';
    emailInput.value = '';
    nameInput.value = '';
    roleSelect.value = UserRole.STUDENT;
    phoneInput.value = '';
    pwdInput.value = '';
    [phoneInput, nameInput, roleSelect, pwdInput].forEach((el) => {
      el.disabled = false;
    });
    pwdGroup.classList.remove('hidden');
    lockBtn.classList.add('hidden');
    editBtn?.classList.add('hidden');
    cancelBtn?.classList.remove('hidden');
    saveBtn.classList.remove('hidden');
    saveBtn.disabled = false;
    saveBtn.textContent = 'Tạo tài khoản';
    resetSection?.classList.add('hidden');
    metaText.textContent = 'Nhập số điện thoại để tạo tài khoản và mã định danh đăng nhập.';
    return;
  }

  const cachedUser = prefetchedUsers?.find((u) => u.id === selectedUserId);
  const u = cachedUser ?? (await ctx.container.repos.users.findById(selectedUserId))?.toPublicDTO();
  if (!u) return;
  const editingNow = isEditMode;

  titleEl.textContent = u.fullName;
  idBadge.textContent = formatShortId(u.id);
  idBadge.title = u.id;
  emailInput.value = u.email;
  nameInput.value = u.fullName;
  roleSelect.value = u.role;
  phoneInput.value = u.phone || '';
  [phoneInput, nameInput, roleSelect].forEach((el) => {
    el.disabled = !editingNow;
  });
  pwdGroup.classList.add('hidden');
  editBtn?.classList.toggle('hidden', editingNow);
  cancelBtn?.classList.toggle('hidden', !editingNow);
  saveBtn.classList.toggle('hidden', !editingNow);
  saveBtn.disabled = false;
  saveBtn.textContent = 'Lưu thay đổi';
  lockBtn.classList.toggle('hidden', editingNow);
  lockBtn.disabled = false;
  lockBtn.textContent = u.status === UserStatus.ACTIVE ? 'Khóa tài khoản' : 'Mở khóa tài khoản';
  const isSelf = u.id === ctx.currentUser.id;
  resetSection?.classList.remove('hidden');
  resetSelfNote?.classList.toggle('hidden', !isSelf);
  resetForm?.classList.toggle('hidden', isSelf);
  metaText.textContent = `Ngày tạo: ${formatDateVN(u.createdAt)} · Trạng thái: ${formatStatusLabel(u.status)}`;
}

async function init() {
  ctx = await bootstrapProtectedPage({ activeNavKey: 'users', allowedRoles: [UserRole.ADMIN] });
  if (!ctx) return;

  ['filter-search', 'filter-role', 'filter-status'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', renderList);
    document.getElementById(id)?.addEventListener('change', renderList);
  });

  document.getElementById('btn-clear-filter')?.addEventListener('click', () => {
    document.getElementById('filter-search').value = '';
    document.getElementById('filter-role').value = '';
    document.getElementById('filter-status').value = '';
    renderList();
  });

  document.getElementById('btn-new-user')?.addEventListener('click', () => {
    isCreateMode = true;
    isEditMode = false;
    renderList();
    renderDetail();
  });

  document.getElementById('btn-edit-user')?.addEventListener('click', async () => {
    if (isCreateMode) return;
    isEditMode = true;
    await renderDetail();
    document.getElementById('input-fullname')?.focus();
  });

  document.getElementById('btn-cancel-user')?.addEventListener('click', () => {
    isCreateMode = false;
    isEditMode = false;
    renderList();
    renderDetail();
  });

  const phoneEl = document.getElementById('input-phone');
  const phoneErrEl = document.getElementById('err-input-phone');
  const nameEl = document.getElementById('input-fullname');
  const nameErrEl = document.getElementById('err-input-fullname');
  const roleEl = document.getElementById('input-role');
  const roleErrEl = document.getElementById('err-input-role');
  const pwdEl = document.getElementById('input-password');
  const pwdErrEl = document.getElementById('err-input-password');

  phoneEl?.addEventListener('input', (e) => {
    setFieldError(phoneEl, phoneErrEl, validateUserPhone(e.target.value));
    const emailPreview = document.getElementById('input-email');
    if (!emailPreview) return;
    try {
      emailPreview.value = ctx.container.services.userService.buildAuthEmailForPhone(e.target.value);
    } catch {
      emailPreview.value = '';
    }
  });
  nameEl?.addEventListener('input', () => setFieldError(nameEl, nameErrEl, validateUserFullName(nameEl.value)));
  roleEl?.addEventListener('change', () => setFieldError(roleEl, roleErrEl, validateUserRole(roleEl.value)));
  pwdEl?.addEventListener('input', () => setFieldError(pwdEl, pwdErrEl, validateUserPassword(pwdEl.value)));

  const userForm = document.getElementById('user-form');
  userForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isCreateMode && !isEditMode) return;
    const phoneMsg = validateUserPhone(phoneEl.value);
    const nameMsg = validateUserFullName(nameEl.value);
    const roleMsg = validateUserRole(roleEl.value);
    const pwdMsg = validateUserPassword(pwdEl.value);
    setFieldError(phoneEl, phoneErrEl, phoneMsg);
    setFieldError(nameEl, nameErrEl, nameMsg);
    setFieldError(roleEl, roleErrEl, roleMsg);
    setFieldError(pwdEl, pwdErrEl, pwdMsg);
    if (phoneMsg || nameMsg || roleMsg || pwdMsg) {
      (phoneMsg ? phoneEl : nameMsg ? nameEl : roleMsg ? roleEl : pwdEl).focus();
      return;
    }

    const submitBtn = userForm.querySelector('button[type="submit"]');
    await withButtonBusy(submitBtn, 'Đang lưu...', async () => {
      try {
        const fullName = nameEl.value;
        const role = roleEl.value;
        const phone = phoneEl.value;

        if (isCreateMode) {
          const initialPassword = pwdEl.value;
          const created = await ctx.container.services.userService.createUser(ctx.currentUser, {
            fullName,
            role,
            phone,
            initialPassword,
          });
          isCreateMode = false;
          isEditMode = false;
          selectedUserId = created.id;
          clearFieldErrors(getUserFormErrorPairs());
          showToast(`Đã cấp mới tài khoản ${created.fullName} (${created.phone}).`, 'success');
        } else {
          const updated = await ctx.container.services.userService.updateUser(ctx.currentUser, selectedUserId, {
            fullName,
            role,
            phone,
          });
          isEditMode = false;
          clearFieldErrors(getUserFormErrorPairs());
          showToast(`Đã cập nhật thông tin ${updated.fullName}.`, 'success');
        }
        await renderList();
      } catch (err) {
        const msg = err.message || 'Không lưu được tài khoản.';
        if (/số điện thoại|điện thoại|trùng|tồn tại|sử dụng/i.test(msg)) {
          setFieldError(phoneEl, phoneErrEl, msg);
          phoneEl.focus();
        } else if (/họ và tên|tên/i.test(msg)) {
          setFieldError(nameEl, nameErrEl, msg);
          nameEl.focus();
        } else if (/vai trò|hạ vai trò/i.test(msg)) {
          setFieldError(roleEl, roleErrEl, msg);
          roleEl.focus();
        } else if (/mật khẩu/i.test(msg)) {
          setFieldError(pwdEl, pwdErrEl, msg);
          pwdEl.focus();
        } else {
          showToast(msg, 'error');
        }
      }
    });
  });

  const lockToggleBtn = document.getElementById('btn-toggle-lock');
  lockToggleBtn?.addEventListener('click', async () => {
    await withButtonBusy(lockToggleBtn, 'Đang xử lý...', async () => {
      try {
        const updated = await ctx.container.services.userService.toggleAccountStatus(ctx.currentUser, selectedUserId);
        isEditMode = false;
        showToast(
          updated.status === UserStatus.LOCKED
            ? `Đã khóa tài khoản ${updated.fullName}.`
            : `Đã mở khóa tài khoản ${updated.fullName}.`,
          'warning'
        );
        await renderList();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  const resetPwdNewEl = document.getElementById('reset-pwd-new');
  const resetPwdNewErrEl = document.getElementById('err-reset-pwd-new');
  const resetPwdConfirmEl = document.getElementById('reset-pwd-confirm');
  const resetPwdConfirmErrEl = document.getElementById('err-reset-pwd-confirm');
  const validateResetPwdGroup = () => {
    const next = resetPwdNewEl.value;
    const confirm = resetPwdConfirmEl.value;
    let newErr = '';
    if (!next) newErr = 'Vui lòng nhập mật khẩu mới.';
    else if (next.length < 8) newErr = 'Mật khẩu mới phải có tối thiểu 8 ký tự.';
    setFieldError(resetPwdNewEl, resetPwdNewErrEl, newErr);

    const confirmErr = confirm && confirm !== next ? 'Mật khẩu xác nhận không khớp.' : '';
    setFieldError(resetPwdConfirmEl, resetPwdConfirmErrEl, confirmErr);
  };
  resetPwdNewEl?.addEventListener('input', validateResetPwdGroup);
  resetPwdConfirmEl?.addEventListener('input', validateResetPwdGroup);

  const resetPwdForm = document.getElementById('reset-pwd-form');
  resetPwdForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const next = resetPwdNewEl.value;
    const confirm = resetPwdConfirmEl.value;
    let newErr = '';
    if (!next) newErr = 'Vui lòng nhập mật khẩu mới.';
    else if (next.length < 8) newErr = 'Mật khẩu mới phải có tối thiểu 8 ký tự.';
    const confirmErr = !confirm
      ? 'Vui lòng xác nhận mật khẩu mới.'
      : confirm !== next
        ? 'Mật khẩu xác nhận không khớp.'
        : '';
    setFieldError(resetPwdNewEl, resetPwdNewErrEl, newErr);
    setFieldError(resetPwdConfirmEl, resetPwdConfirmErrEl, confirmErr);
    if (newErr || confirmErr) {
      (newErr ? resetPwdNewEl : resetPwdConfirmEl).focus();
      return;
    }

    const submitBtn = document.getElementById('btn-reset-password');
    await withButtonBusy(submitBtn, 'Đang cập nhật...', async () => {
      try {
        const target = await ctx.container.repos.users.findById(selectedUserId);
        await ctx.container.services.userService.resetUserPassword(ctx.currentUser, selectedUserId, next, confirm);
        resetPwdForm.reset();
        clearFieldErrors(getResetPwdErrorPairs());
        showToast(
          `Đã đặt lại mật khẩu cho ${target ? `${target.fullName} (${target.phone || target.email})` : 'tài khoản'}.`,
          'success'
        );
      } catch (err) {
        const msg = err.message || 'Không đặt lại được mật khẩu.';
        if (/xác nhận/i.test(msg)) {
          setFieldError(resetPwdConfirmEl, resetPwdConfirmErrEl, msg);
          resetPwdConfirmEl.focus();
        } else if (/mật khẩu mới|tối thiểu 8/i.test(msg)) {
          setFieldError(resetPwdNewEl, resetPwdNewErrEl, msg);
          resetPwdNewEl.focus();
        } else {
          showToast(msg, 'error');
        }
      }
    });
  });

  await renderList();
}

runPageInit(init);
