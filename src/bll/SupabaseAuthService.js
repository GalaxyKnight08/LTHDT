import { BaseUser } from '../domain/entities/BaseUser.js';
import { UserRole } from '../domain/enums/LmsEnums.js';
import { AuthorizationError, ValidationError } from '../domain/errors/DomainErrors.js';
import { SupabaseClient } from '../dal/supabase/SupabaseClient.js';

/**
 * AuthService dành cho chế độ Supabase Auth:
 * - Đăng nhập bằng SĐT thông qua email nội bộ thống nhất <phone>@noreply.internal
 * - Hỗ trợ công tắc Xác thực 2 lớp (TOTP) dành riêng cho tài khoản ADMIN (0 bảng mới, dùng auth.mfa_factors)
 * - Tự đổi SĐT hoặc Admin quản lý tài khoản qua Edge Function "manage-users"
 */
export class SupabaseAuthService {
  #client;
  #adapter;
  #clock;
  #emailConfig;

  constructor({
    client,
    adapter,
    clock = () => new Date(),
    emailConfig = { domain: 'noreply.internal' },
  }) {
    this.#client = client;
    this.#adapter = adapter;
    this.#clock = clock;
    this.#emailConfig = emailConfig;
  }

  buildAuthEmail(phone) {
    return BaseUser.buildAuthEmailFromPhone(phone, this.#emailConfig);
  }

  #normalizeOtp(code) {
    const digits = String(code ?? '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(digits)) {
      throw new ValidationError('Mã xác thực OTP phải gồm đúng 6 chữ số.', 'otp');
    }
    return digits;
  }

  #normalizeQrCodeUrl(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return '';
    if (/^data:image\/svg\+xml/i.test(s)) return s;
    const svgIdx = s.search(/<svg[\s>]/i);
    if (svgIdx === -1) return '';
    let svgMarkup = s.slice(svgIdx);
    // GoTrue/SVGo trả về <svg width="219" height="219"> không kèm viewBox -> bổ sung viewBox để không bị cắt khi thu phóng
    svgMarkup = svgMarkup.replace(/<svg\b([^>]*)>/i, (fullTag, attrs) => {
      if (/\bviewBox\s*=/i.test(attrs)) return fullTag;
      const wMatch = attrs.match(/\bwidth\s*=\s*["']?(\d+(?:\.\d+)?)/i);
      const hMatch = attrs.match(/\bheight\s*=\s*["']?(\d+(?:\.\d+)?)/i);
      if (!wMatch || !hMatch) return fullTag;
      return `<svg${attrs} viewBox="0 0 ${wMatch[1]} ${hMatch[1]}">`;
    });
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  }

  #findVerifiedTotp(factors) {
    return (Array.isArray(factors) ? factors : []).find(
      (f) => f?.factor_type === 'totp' && f?.status === 'verified'
    ) || null;
  }

  async login(phone, plainPassword) {
    if (!phone || !plainPassword) {
      throw new ValidationError('Vui lòng nhập đầy đủ số điện thoại và mật khẩu.', 'phone');
    }
    const normalizedPhone = BaseUser.validatePhone(phone);
    const authEmail = this.buildAuthEmail(normalizedPhone);
    const authSession = await this.#client.authSignInWithPassword(authEmail, plainPassword);
    const authUserId = authSession?.user?.id;
    if (!authUserId) {
      throw new AuthorizationError('Không xác định được tài khoản Supabase Auth.');
    }

    const rows = await this.#client.select(
      'users',
      `select=*&auth_uid=eq.${encodeURIComponent(authUserId)}&limit=1`
    );
    if (!rows[0]) {
      await this.#client.authSignOut(authSession.access_token);
      throw new AuthorizationError('Tài khoản chưa được liên kết hồ sơ người dùng trên hệ thống.');
    }

    const user = this.#adapter.adaptRowToDomain('users', rows[0]);
    user.assertActive();

    const now = this.#clock();
    const expiresAt = authSession.expires_at
      ? new Date(authSession.expires_at * 1000).toISOString()
      : new Date(now.getTime() + 120 * 60 * 1000).toISOString();

    let mfaRequired = false;
    let factorId = null;
    const currentAal = SupabaseClient.decodeJwtPayload(authSession.access_token)?.aal || 'aal1';
    if (user.role === UserRole.ADMIN && currentAal !== 'aal2') {
      const factors = await this.#client.authMfaListFactors(authSession.access_token);
      const verifiedTotp = this.#findVerifiedTotp(factors);
      if (verifiedTotp) {
        mfaRequired = true;
        factorId = verifiedTotp.id;
      }
    }

    return {
      user: user.toPublicDTO(),
      landingRoute: user.getDefaultLandingRoute(),
      issuedAt: now.toISOString(),
      expiresAt,
      accessToken: authSession.access_token,
      refreshToken: authSession.refresh_token ?? null,
      aal: currentAal,
      mfaRequired,
      factorId,
    };
  }

  async verifyMfaLogin({ factorId, code, pendingSession }) {
    if (!factorId || !pendingSession?.accessToken) {
      throw new AuthorizationError('Phiên xác thực 2 lớp không hợp lệ. Vui lòng đăng nhập lại.');
    }
    const otp = this.#normalizeOtp(code);
    const challenge = await this.#client.authMfaChallenge(factorId, pendingSession.accessToken);
    const challengeId = challenge?.id;
    if (!challengeId) {
      throw new AuthorizationError('Không tạo được thử thách OTP từ máy chủ.');
    }
    const verified = await this.#client.authMfaVerify(factorId, challengeId, otp, {
      accessToken: pendingSession.accessToken,
      updateSession: true,
    });
    const now = this.#clock();
    const expiresAt = verified?.expires_at
      ? new Date(verified.expires_at * 1000).toISOString()
      : pendingSession.expiresAt;

    return {
      user: pendingSession.user,
      landingRoute: pendingSession.landingRoute,
      issuedAt: now.toISOString(),
      expiresAt,
      accessToken: verified?.access_token ?? pendingSession.accessToken,
      refreshToken: verified?.refresh_token ?? pendingSession.refreshToken ?? null,
      aal: 'aal2',
      mfaRequired: false,
      factorId: null,
    };
  }

  async getMfaStatus() {
    const factors = await this.#client.authMfaListFactors();
    const verified = this.#findVerifiedTotp(factors);
    const unverifiedFactorIds = (Array.isArray(factors) ? factors : [])
      .filter((f) => f?.factor_type === 'totp' && f?.status !== 'verified')
      .map((f) => f.id)
      .filter(Boolean);
    return {
      supported: true,
      enabled: Boolean(verified),
      factorId: verified?.id ?? null,
      friendlyName: verified?.friendly_name ?? null,
      aal: this.#client.getCurrentAal(),
      unverifiedFactorIds,
    };
  }

  async enrollMfa({ friendlyName = 'LexisEdu Admin' } = {}) {
    const status = await this.getMfaStatus();
    // Dọn các factor chưa xác minh cũ để tránh lỗi trùng tên khi người dùng bật rồi hủy
    for (const staleId of status.unverifiedFactorIds) {
      try {
        await this.#client.authMfaUnenroll(staleId);
      } catch {
        // bỏ qua nếu factor cũ đã bị xóa
      }
    }
    const enrolled = await this.#client.authMfaEnroll({
      factorType: 'totp',
      friendlyName,
    });
    const secret = enrolled?.totp?.secret || '';
    const uri = enrolled?.totp?.uri || '';
    const qrCodeUrl = this.#normalizeQrCodeUrl(enrolled?.totp?.qr_code);
    if (!enrolled?.id || !secret) {
      throw new AuthorizationError('Không khởi tạo được khóa xác thực TOTP từ Supabase Auth.');
    }
    return {
      factorId: enrolled.id,
      secret,
      uri,
      qrCodeUrl,
      friendlyName: enrolled.friendly_name || friendlyName,
    };
  }

  async verifyMfaSetup({ factorId, code }) {
    if (!factorId) throw new ValidationError('Thiếu mã thiết bị xác thực TOTP.', 'otp');
    const otp = this.#normalizeOtp(code);
    const challenge = await this.#client.authMfaChallenge(factorId);
    const verified = await this.#client.authMfaVerify(factorId, challenge.id, otp, {
      updateSession: true,
    });
    const expiresAt = verified?.expires_at
      ? new Date(verified.expires_at * 1000).toISOString()
      : null;
    return {
      enabled: true,
      factorId,
      accessToken: verified?.access_token ?? this.#client.accessToken,
      refreshToken: verified?.refresh_token ?? this.#client.refreshToken,
      expiresAt,
      aal: 'aal2',
    };
  }

  async cancelPendingMfaEnroll(factorId) {
    if (!factorId) return false;
    try {
      await this.#client.authMfaUnenroll(factorId);
      return true;
    } catch {
      return false;
    }
  }

  async disableMfa({ factorId, code }) {
    if (!factorId) throw new ValidationError('Chưa tìm thấy thiết bị xác thực đang bật.', 'otp');
    const otp = this.#normalizeOtp(code);
    const challenge = await this.#client.authMfaChallenge(factorId);
    await this.#client.authMfaVerify(factorId, challenge.id, otp, {
      updateSession: true,
    });
    await this.#client.authMfaUnenroll(factorId);
    // Làm mới JWT để đưa claim aal về lại aal1 cleanly sau khi tắt MFA
    let refreshed = null;
    if (this.#client.refreshToken) {
      try {
        refreshed = await this.#client.authRefreshSession(this.#client.refreshToken);
      } catch {
        refreshed = null;
      }
    }
    const expiresAt = refreshed?.expires_at
      ? new Date(refreshed.expires_at * 1000).toISOString()
      : null;
    return {
      enabled: false,
      accessToken: refreshed?.access_token ?? this.#client.accessToken,
      refreshToken: refreshed?.refresh_token ?? this.#client.refreshToken,
      expiresAt,
      aal: 'aal1',
    };
  }

  isSessionExpired(session) {
    if (!session || !session.expiresAt) return true;
    return this.#clock().getTime() >= new Date(session.expiresAt).getTime();
  }

  async updatePersonalProfile(actorId, { fullName, phone, avatarUrl }) {
    const res = await this.#client.invokeFunction('manage-users', {
      action: 'update_user_phone',
      userId: actorId,
      fullName,
      phone,
      avatarUrl,
    });
    return this.#adapter.adaptRowToDomain('users', res.user).toPublicDTO();
  }

  async changePassword(actorId, currentPassword, newPassword, confirmPassword) {
    if (!newPassword || newPassword.length < 8) {
      throw new ValidationError('Mật khẩu mới phải có tối thiểu 8 ký tự.', 'newPassword');
    }
    if (newPassword !== confirmPassword) {
      throw new ValidationError('Mật khẩu xác nhận không khớp.', 'confirmPassword');
    }
    const rows = await this.#client.select(
      'users',
      `select=email&id=eq.${encodeURIComponent(String(actorId))}&limit=1`
    );
    const email = rows[0]?.email;
    if (!email) {
      throw new AuthorizationError('Không tìm thấy tài khoản để xác minh mật khẩu hiện tại.');
    }
    try {
      // Không ghi đè token hiện tại để tránh hạ cấp phiên Admin từ aal2 về aal1
      await this.#client.authSignInWithPassword(email, currentPassword, { updateSession: false });
    } catch (err) {
      if (err instanceof AuthorizationError) {
        throw new AuthorizationError('Mật khẩu hiện tại không chính xác.');
      }
      throw err;
    }
    await this.#client.authUpdatePassword(newPassword);
    return true;
  }

  async logout() {
    await this.#client.authSignOut();
  }
}
