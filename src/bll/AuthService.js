import { BaseUser } from '../domain/entities/BaseUser.js';
import { UserRole } from '../domain/enums/LmsEnums.js';
import { AuthorizationError, BusinessRuleError, NotFoundError, ValidationError } from '../domain/errors/DomainErrors.js';
import { hashPasswordSync, verifyPasswordSync } from './PasswordHasher.js';

/**
 * BLL Service cho F1.1.1 (Đăng nhập bằng SĐT, hết hạn phiên, điều hướng) và F1.1.3 (Hồ sơ & Đổi mật khẩu).
 * Khi chuyển lên Supabase Auth: dùng BaseUser.buildAuthEmailFromPhone(normalizedPhone, this.#emailConfig)
 * làm email định danh thống nhất cho signInWithPassword({ email, password }) và auth.updateUser({ email }).
 * Chế độ Mock hỗ trợ giả lập công tắc TOTP Admin với mã OTP mẫu "123456".
 */
export class AuthService {
  #userRepo;
  #clock;
  #emailConfig;
  #mfaStateByUserId;

  constructor({
    userRepo,
    clock = () => new Date(),
    emailConfig = { domain: 'noreply.internal' },
  }) {
    this.#userRepo = userRepo;
    this.#clock = clock;
    this.#emailConfig = emailConfig;
    this.#mfaStateByUserId = new Map();
  }

  buildAuthEmail(phone) {
    return BaseUser.buildAuthEmailFromPhone(phone, this.#emailConfig);
  }

  #validateMockOtp(code) {
    const digits = String(code ?? '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(digits)) {
      throw new ValidationError('Mã xác thực OTP phải gồm đúng 6 chữ số.', 'otp');
    }
    if (digits !== '123456') {
      throw new ValidationError('Mã OTP 6 số không đúng (chế độ dữ liệu mẫu dùng mã 123456).', 'otp');
    }
    return digits;
  }

  async login(phone, plainPassword) {
    if (!phone || !plainPassword) {
      throw new ValidationError('Vui lòng nhập đầy đủ số điện thoại và mật khẩu.', 'phone');
    }
    const normalizedPhone = BaseUser.validatePhone(phone);
    // Ánh xạ sang email nội bộ chuẩn Supabase Auth từ cùng 1 nguồn cấu hình
    this.buildAuthEmail(normalizedPhone);

    const user = (await this.#userRepo.findAll()).find((u) => u.phone === normalizedPhone);
    if (!user || !verifyPasswordSync(plainPassword, user.passwordHash)) {
      throw new AuthorizationError('Số điện thoại hoặc mật khẩu không chính xác.');
    }
    user.assertActive();

    const now = this.#clock();
    const mfaEntry = this.#mfaStateByUserId.get(user.id);
    const mfaRequired = user.role === UserRole.ADMIN && Boolean(mfaEntry?.enabled);
    return {
      user: user.toPublicDTO(),
      landingRoute: user.getDefaultLandingRoute(),
      issuedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 120 * 60 * 1000).toISOString(),
      aal: 'aal1',
      mfaRequired,
      factorId: mfaRequired ? mfaEntry.factorId : null,
    };
  }

  async verifyMfaLogin({ factorId, code, pendingSession }) {
    if (!factorId || !pendingSession?.user) {
      throw new AuthorizationError('Phiên xác thực 2 lớp không hợp lệ. Vui lòng đăng nhập lại.');
    }
    this.#validateMockOtp(code);
    const now = this.#clock();
    return {
      user: pendingSession.user,
      landingRoute: pendingSession.landingRoute,
      issuedAt: now.toISOString(),
      expiresAt: pendingSession.expiresAt || new Date(now.getTime() + 120 * 60 * 1000).toISOString(),
      aal: 'aal2',
      mfaRequired: false,
      factorId: null,
    };
  }

  async getMfaStatus(actorId = null) {
    const entry = actorId ? this.#mfaStateByUserId.get(actorId) : null;
    return {
      supported: true,
      enabled: Boolean(entry?.enabled),
      factorId: entry?.enabled ? entry.factorId : null,
      friendlyName: entry?.friendlyName ?? null,
      aal: entry?.enabled ? 'aal2' : 'aal1',
      unverifiedFactorIds: [],
    };
  }

  async enrollMfa({ actorId = 'mock-admin', friendlyName = 'LexisEdu Admin' } = {}) {
    const factorId = `mock-totp-${Date.now().toString(36)}`;
    this.#mfaStateByUserId.set(actorId, { enabled: false, factorId, friendlyName });
    return {
      factorId,
      secret: 'LEXISEDUMOCKDEMO',
      uri: `otpauth://totp/LexisEdu:${encodeURIComponent(friendlyName)}?secret=LEXISEDUMOCKDEMO&issuer=LexisEdu`,
      qrCodeUrl: '',
      friendlyName,
    };
  }

  async verifyMfaSetup({ actorId = 'mock-admin', factorId, code }) {
    this.#validateMockOtp(code);
    this.#mfaStateByUserId.set(actorId, { enabled: true, factorId, friendlyName: 'LexisEdu Admin' });
    return { enabled: true, factorId, aal: 'aal2' };
  }

  async cancelPendingMfaEnroll() {
    return true;
  }

  async disableMfa({ actorId = 'mock-admin', factorId, code }) {
    if (!factorId) throw new ValidationError('Chưa tìm thấy thiết bị xác thực đang bật.', 'otp');
    this.#validateMockOtp(code);
    this.#mfaStateByUserId.delete(actorId);
    return { enabled: false, aal: 'aal1' };
  }

  isSessionExpired(session) {
    if (!session || !session.expiresAt) return true;
    return this.#clock().getTime() >= new Date(session.expiresAt).getTime();
  }

  async updatePersonalProfile(actorId, { fullName, phone, avatarUrl }) {
    const user = await this.#userRepo.findById(actorId);
    if (!user) throw new NotFoundError('người dùng', actorId);
    user.assertActive();

    let nextPhone = undefined;
    let nextEmail = undefined;
    if (phone !== undefined) {
      if (!String(phone ?? '').trim()) {
        throw new ValidationError('Số điện thoại đăng nhập không được để trống.', 'phone');
      }
      nextPhone = BaseUser.validatePhone(phone);
      const duplicate = (await this.#userRepo.findAll()).some(
        (u) => u.id !== actorId && u.phone === nextPhone
      );
      if (duplicate) {
        throw new BusinessRuleError(`Số điện thoại "${nextPhone}" đã được sử dụng bởi tài khoản khác.`);
      }
      nextEmail = this.buildAuthEmail(nextPhone);
    }

    user.updateProfile({ fullName, phone: nextPhone, email: nextEmail, avatarUrl });
    await this.#userRepo.update(user);
    return user.toPublicDTO();
  }

  async changePassword(actorId, currentPassword, newPassword, confirmPassword) {
    const user = await this.#userRepo.findById(actorId);
    if (!user) throw new NotFoundError('người dùng', actorId);
    user.assertActive();

    if (!verifyPasswordSync(currentPassword, user.passwordHash)) {
      throw new AuthorizationError('Mật khẩu hiện tại không chính xác.');
    }
    if (!newPassword || newPassword.length < 8) {
      throw new ValidationError('Mật khẩu mới phải có tối thiểu 8 ký tự.', 'newPassword');
    }
    if (newPassword !== confirmPassword) {
      throw new ValidationError('Mật khẩu xác nhận không khớp.', 'confirmPassword');
    }

    user.changePasswordHash(hashPasswordSync(newPassword));
    await this.#userRepo.update(user);
    return true;
  }
}
