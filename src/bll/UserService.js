import { BaseUser, createUserEntity } from '../domain/entities/BaseUser.js';
import { UserRole, UserStatus } from '../domain/enums/LmsEnums.js';
import { AuthorizationError, BusinessRuleError, NotFoundError, ValidationError } from '../domain/errors/DomainErrors.js';
import { hashPasswordSync } from './PasswordHasher.js';

/**
 * BLL Service cho F1.1.2 (Cấp mới, cập nhật, phân vai trò, khóa/mở tài khoản — T01 CRU Không xóa).
 */
export class UserService {
  #userRepo;
  #edgeClient;
  #adapter;
  #idGenerator;
  #emailConfig;

  constructor({
    userRepo,
    edgeClient = null,
    adapter = null,
    idGenerator = () => `usr-${Date.now().toString(36)}`,
    emailConfig = { prefix: 'lexisedu', domain: 'noreply.internal' },
  }) {
    this.#userRepo = userRepo;
    this.#edgeClient = edgeClient;
    this.#adapter = adapter;
    this.#idGenerator = idGenerator;
    this.#emailConfig = emailConfig;
  }

  buildAuthEmailForPhone(phone) {
    return BaseUser.buildAuthEmailFromPhone(phone, this.#emailConfig);
  }

  async generateSyntheticGmail(actor, { fullName, role }) {
    this.#assertAdmin(actor);
    const existingEmails = (await this.#userRepo.findAll()).map((u) => u.email);
    return BaseUser.generateStructuredGmail(fullName, role, existingEmails, this.#emailConfig);
  }

  #assertAdmin(actor) {
    if (!actor || actor.role !== UserRole.ADMIN) {
      throw new AuthorizationError('Chỉ Quản trị viên (Admin) mới được quản lý tài khoản người dùng.');
    }
  }

  async listUsers(actor, { search = '', role = '', status = '' } = {}) {
    this.#assertAdmin(actor);
    const keyword = search.trim().toLowerCase();
    const phoneKeyword = keyword.replace(/[\s.\-()]/g, '');
    return (await this.#userRepo.findAll())
      .filter((u) => {
        if (role && u.role !== role) return false;
        if (status && u.status !== status) return false;
        if (keyword) {
          const matchName = u.fullName.toLowerCase().includes(keyword);
          const matchPhone = Boolean(u.phone && phoneKeyword && u.phone.includes(phoneKeyword));
          const matchEmail = u.email.toLowerCase().includes(keyword);
          if (!matchName && !matchPhone && !matchEmail) return false;
        }
        return true;
      })
      .map((u) => u.toPublicDTO());
  }

  async createUser(actor, { phone, fullName, role, initialPassword }) {
    this.#assertAdmin(actor);
    if (!phone || !String(phone).trim()) {
      throw new ValidationError('Số điện thoại không được để trống.', 'phone');
    }
    const normalizedPhone = BaseUser.validatePhone(phone);
    const authEmail = this.buildAuthEmailForPhone(normalizedPhone);
    const allUsers = await this.#userRepo.findAll();
    if (allUsers.some((u) => u.phone === normalizedPhone)) {
      throw new BusinessRuleError(`Số điện thoại "${normalizedPhone}" đã tồn tại trên hệ thống.`);
    }
    if (allUsers.some((u) => u.email === authEmail)) {
      throw new BusinessRuleError(`Tài khoản "${authEmail}" đã tồn tại trên hệ thống.`);
    }
    if (!initialPassword || initialPassword.length < 8) {
      throw new ValidationError('Mật khẩu khởi tạo phải tối thiểu 8 ký tự.', 'initialPassword');
    }

    if (this.#edgeClient) {
      const res = await this.#edgeClient.invokeFunction('manage-users', {
        action: 'create_user',
        phone: normalizedPhone,
        fullName,
        role,
        initialPassword,
      });
      return this.#adapter.adaptRowToDomain('users', res.user).toPublicDTO();
    }

    const entity = createUserEntity({
      id: this.#idGenerator(),
      email: authEmail,
      fullName,
      role,
      phone: normalizedPhone,
      status: UserStatus.ACTIVE,
      passwordHash: hashPasswordSync(initialPassword),
    });
    const saved = await this.#userRepo.insert(entity);
    return (saved ?? entity).toPublicDTO();
  }

  async updateUser(actor, userId, { fullName, role, phone }) {
    this.#assertAdmin(actor);
    const existing = await this.#userRepo.findById(userId);
    if (!existing) throw new NotFoundError('tài khoản', userId);
    if (existing.id === actor.id && role && role !== UserRole.ADMIN) {
      throw new BusinessRuleError('Không thể tự hạ vai trò Admin của chính bạn.');
    }

    let nextPhone = existing.phone;
    let nextEmail = existing.email;
    if (phone !== undefined) {
      if (!String(phone ?? '').trim()) {
        throw new ValidationError('Số điện thoại đăng nhập không được để trống.', 'phone');
      }
      nextPhone = BaseUser.validatePhone(phone);
      const duplicate = (await this.#userRepo.findAll()).some(
        (u) => u.id !== userId && u.phone === nextPhone
      );
      if (duplicate) {
        throw new BusinessRuleError(`Số điện thoại "${nextPhone}" đã được sử dụng bởi tài khoản khác.`);
      }
      nextEmail = this.buildAuthEmailForPhone(nextPhone);
    }

    if (this.#edgeClient) {
      const payload = { action: 'update_user_phone', userId };
      if (fullName !== undefined) payload.fullName = fullName;
      if (role !== undefined) payload.role = role;
      if (phone !== undefined) payload.phone = nextPhone;
      const res = await this.#edgeClient.invokeFunction('manage-users', payload);
      return this.#adapter.adaptRowToDomain('users', res.user).toPublicDTO();
    }

    const nextRole = role ?? existing.role;
    const updated = createUserEntity({
      id: existing.id,
      email: nextEmail,
      fullName: fullName ?? existing.fullName,
      role: nextRole,
      phone: nextPhone,
      avatarUrl: existing.avatarUrl,
      status: existing.status,
      passwordHash: existing.passwordHash,
      supabaseAuthUid: existing.supabaseAuthUid,
      createdAt: existing.createdAt,
    });
    await this.#userRepo.update(updated);
    return updated.toPublicDTO();
  }

  async toggleAccountStatus(actor, userId) {
    this.#assertAdmin(actor);
    const user = await this.#userRepo.findById(userId);
    if (!user) throw new NotFoundError('tài khoản', userId);
    if (user.id === actor.id) {
      throw new BusinessRuleError('Không thể tự khóa tài khoản đang đăng nhập.');
    }
    const nextStatus = user.isActive() ? UserStatus.LOCKED : UserStatus.ACTIVE;
    user.toggleStatus(nextStatus);
    await this.#userRepo.update(user);
    return user.toPublicDTO();
  }

  async resetUserPassword(actor, userId, newPassword, confirmPassword = newPassword) {
    this.#assertAdmin(actor);
    const target = await this.#userRepo.findById(userId);
    if (!target) throw new NotFoundError('tài khoản', userId);
    if (target.id === actor.id) {
      throw new BusinessRuleError('Vui lòng đổi mật khẩu của chính bạn tại trang Hồ sơ & Mật khẩu (F1.1.3).');
    }
    if (!newPassword || String(newPassword).length < 8) {
      throw new ValidationError('Mật khẩu mới phải có tối thiểu 8 ký tự.', 'newPassword');
    }
    if (newPassword !== confirmPassword) {
      throw new ValidationError('Mật khẩu xác nhận không khớp.', 'confirmPassword');
    }

    if (this.#edgeClient) {
      await this.#edgeClient.invokeFunction('manage-users', {
        action: 'reset_password',
        userId: target.id,
        newPassword,
      });
      return true;
    }

    target.changePasswordHash(hashPasswordSync(newPassword));
    await this.#userRepo.update(target);
    return true;
  }
}
