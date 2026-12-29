import { UserRole, UserStatus } from '../enums/LmsEnums.js';
import { AppError, AuthorizationError, ValidationError } from '../errors/DomainErrors.js';

function normalizeSafeAvatarUrl(avatarUrl) {
  if (avatarUrl === null || avatarUrl === undefined) return null;
  if (typeof avatarUrl !== 'string') {
    throw new ValidationError('Đường dẫn ảnh đại diện không hợp lệ.', 'avatarUrl');
  }
  const trimmed = avatarUrl.trim();
  if (!trimmed) return null;
  if (!/^(https?:\/\/|\/|\.\/|\.\.\/|data:image\/)/i.test(trimmed)) {
    throw new ValidationError('Đường dẫn ảnh đại diện sử dụng giao thức không an toàn.', 'avatarUrl');
  }
  return trimmed;
}

/**
 * Lớp cha trừu tượng cho người dùng T01 (users) — bảo vệ bất biến và cung cấp khung đa hình Is-A / LSP.
 */
export class BaseUser {
  #id;
  #email;
  #fullName;
  #role;
  #phone;
  #avatarUrl;
  #status;
  #passwordHash;
  #supabaseAuthUid;
  #createdAt;

  constructor({
    id,
    email,
    fullName,
    role,
    phone = null,
    avatarUrl = null,
    status = UserStatus.ACTIVE,
    passwordHash = null,
    supabaseAuthUid = null,
    createdAt = new Date().toISOString(),
  }) {
    if (new.target === BaseUser) {
      throw new ValidationError('Không khởi tạo trực tiếp lớp trừu tượng BaseUser.');
    }
    if (!id) throw new ValidationError('Thiếu mã người dùng.', 'id');
    BaseUser.validateEmail(email);
    BaseUser.validateFullName(fullName);
    if (!Object.values(UserRole).includes(role)) {
      throw new ValidationError('Vai trò người dùng không hợp lệ.', 'role');
    }
    if (!Object.values(UserStatus).includes(status)) {
      throw new ValidationError('Trạng thái tài khoản không hợp lệ.', 'status');
    }
    if (passwordHash !== null && passwordHash !== undefined && String(passwordHash).length < 16) {
      throw new ValidationError('Mật khẩu bắt buộc phải lưu dưới dạng băm an toàn.', 'passwordHash');
    }

    this.#id = id;
    this.#email = email.trim().toLowerCase();
    this.#fullName = fullName.trim();
    this.#role = role;
    if (typeof phone === 'string' && phone.trim()) {
      const normalizedPhone = BaseUser.normalizePhone(phone);
      BaseUser.validatePhone(normalizedPhone);
      this.#phone = normalizedPhone;
    } else {
      this.#phone = null;
    }
    this.#avatarUrl = normalizeSafeAvatarUrl(avatarUrl);
    this.#status = status;
    this.#passwordHash = passwordHash ?? null;
    this.#supabaseAuthUid = supabaseAuthUid;
    this.#createdAt = createdAt;
  }

  /**
   * Sinh Gmail cấu trúc giả chuẩn hóa sẵn sàng cho Supabase Auth (lexisedu.{ad|gv|hv}.{slug}@gmail.com).
   */
  static generateStructuredGmail(
    fullName,
    role,
    existingEmails = [],
    { prefix = 'lexisedu', domain = 'gmail.com' } = {}
  ) {
    const roleTagMap = {
      [UserRole.ADMIN]: 'ad',
      [UserRole.TEACHER]: 'gv',
      [UserRole.STUDENT]: 'hv',
    };
    const roleTag = roleTagMap[role];
    if (!roleTag) {
      throw new ValidationError(`Vai trò người dùng không hợp lệ khi sinh email: ${role}`, 'role');
    }
    const rawSlug = String(fullName || 'nguoidung')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '');
    const slug = rawSlug || 'user';
    const taken = new Set(existingEmails.map((e) => String(e).trim().toLowerCase()));
    let candidate = `${prefix}.${roleTag}.${slug}@${domain}`;
    let counter = 2;
    while (taken.has(candidate)) {
      candidate = `${prefix}.${roleTag}.${slug}${counter}@${domain}`;
      counter += 1;
    }
    return candidate;
  }

  /**
   * Chuẩn hóa SĐT Việt Nam: loại khoảng trắng/ký tự phân tách, quy +84 / 84 về đầu 0.
   */
  static normalizePhone(phone) {
    if (typeof phone !== 'string') return '';
    let cleaned = phone.replace(/[\s.\-()]/g, '');
    if (cleaned.startsWith('+84') && /^(\+84)[0-9]{9,10}$/.test(cleaned)) {
      cleaned = `0${cleaned.slice(3)}`;
    } else if (cleaned.startsWith('84') && /^(84)[0-9]{9,10}$/.test(cleaned)) {
      cleaned = `0${cleaned.slice(2)}`;
    }
    return cleaned;
  }

  static validatePhone(phone) {
    const normalized = BaseUser.normalizePhone(phone);
    if (!/^0[0-9]{9,10}$/.test(normalized)) {
      throw new ValidationError('Số điện thoại phải gồm 10–11 chữ số và bắt đầu bằng số 0.', 'phone');
    }
    return normalized;
  }

  /**
   * Ánh xạ thống nhất từ SĐT sang email nội bộ Supabase Auth (dùng chung 1 nguồn cấu hình).
   */
  static buildAuthEmailFromPhone(phone, { domain = 'noreply.internal' } = {}) {
    const normalizedPhone = BaseUser.validatePhone(phone);
    const normalizedDomain = String(domain || 'noreply.internal').trim().toLowerCase();
    return `${normalizedPhone}@${normalizedDomain}`;
  }

  static validateEmail(email) {
    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      throw new ValidationError('Email không đúng định dạng.', 'email');
    }
  }

  static validateFullName(fullName) {
    if (typeof fullName !== 'string' || fullName.trim().length < 2) {
      throw new ValidationError('Họ và tên phải có ít nhất 2 ký tự.', 'fullName');
    }
  }

  get id() { return this.#id; }
  get email() { return this.#email; }
  get fullName() { return this.#fullName; }
  get role() { return this.#role; }
  get phone() { return this.#phone; }
  get avatarUrl() { return this.#avatarUrl; }
  get status() { return this.#status; }
  get passwordHash() { return this.#passwordHash; }
  get supabaseAuthUid() { return this.#supabaseAuthUid; }
  get createdAt() { return this.#createdAt; }

  isActive() {
    return this.#status === UserStatus.ACTIVE;
  }

  assertActive() {
    if (!this.isActive()) {
      throw new AuthorizationError('Tài khoản hiện đang bị khóa. Vui lòng liên hệ Quản trị viên.');
    }
  }

  updateProfile({ fullName, phone, avatarUrl, email }) {
    if (fullName !== undefined) {
      BaseUser.validateFullName(fullName);
      this.#fullName = fullName.trim();
    }
    if (phone !== undefined) {
      if (typeof phone === 'string' && phone.trim()) {
        this.#phone = BaseUser.validatePhone(phone);
      } else {
        this.#phone = null;
      }
    }
    if (email !== undefined) {
      BaseUser.validateEmail(email);
      this.#email = email.trim().toLowerCase();
    }
    if (avatarUrl !== undefined) {
      this.#avatarUrl = normalizeSafeAvatarUrl(avatarUrl);
    }
  }

  changePasswordHash(newHash) {
    if (!newHash || String(newHash).length < 16) {
      throw new ValidationError('Mật khẩu băm mới không hợp lệ.', 'passwordHash');
    }
    this.#passwordHash = newHash;
  }

  toggleStatus(nextStatus) {
    if (!Object.values(UserStatus).includes(nextStatus)) {
      throw new ValidationError('Trạng thái tài khoản không hợp lệ.', 'status');
    }
    this.#status = nextStatus;
  }

  /** Đa hình LSP: đường dẫn mặc định sau đăng nhập */
  getDefaultLandingRoute() {
    throw new AppError('Lớp con phải ghi đè getDefaultLandingRoute().', 'NOT_IMPLEMENTED');
  }

  /** Đa hình LSP: danh sách quyền nghiệp vụ cốt lõi */
  getCapabilities() {
    throw new AppError('Lớp con phải ghi đè getCapabilities().', 'NOT_IMPLEMENTED');
  }

  canAccessCapability(capability) {
    return this.isActive() && this.getCapabilities().includes(capability);
  }

  toPublicDTO() {
    return {
      id: this.#id,
      email: this.#email,
      fullName: this.#fullName,
      role: this.#role,
      phone: this.#phone,
      avatarUrl: this.#avatarUrl,
      status: this.#status,
      supabaseAuthUid: this.#supabaseAuthUid,
      createdAt: this.#createdAt,
    };
  }
}

export class AdminUser extends BaseUser {
  constructor(props) {
    super({ ...props, role: UserRole.ADMIN });
  }

  getDefaultLandingRoute() {
    return 'pages/f1.2.1-courses.html';
  }

  getCapabilities() {
    return [
      'users:manage',
      'profile:edit',
      'courses:manage',
      'classes:manage',
      'enrollments:manage',
      'progress:view_all',
      'certificates:manage',
      'notifications:manage',
      'reports:view_all',
      'reports:teacher_kpi',
    ];
  }
}

export class TeacherUser extends BaseUser {
  constructor(props) {
    super({ ...props, role: UserRole.TEACHER });
  }

  getDefaultLandingRoute() {
    return 'pages/f1.2.2-classes.html';
  }

  getCapabilities() {
    return [
      'profile:edit',
      'classes:view_assigned',
      'lessons:manage_assigned',
      'progress:view_assigned',
      'assessments:manage_assigned',
      'grading:rubric',
      'discussions:reply',
      'notifications:send_class',
      'reports:view_assigned',
    ];
  }
}

export class StudentUser extends BaseUser {
  constructor(props) {
    super({ ...props, role: UserRole.STUDENT });
  }

  getDefaultLandingRoute() {
    return 'pages/f1.2.3-enrollments.html';
  }

  getCapabilities() {
    return [
      'profile:edit',
      'classes:view_enrolled',
      'lessons:learn',
      'assessments:submit',
      'exams:take',
      'results:view_own',
      'discussions:ask',
      'certificates:view_own',
      'notifications:read_own',
    ];
  }
}

/**
 * Factory tạo đúng lớp con đa hình theo vai trò từ dữ liệu đã chuẩn hóa.
 */
export function createUserEntity(props) {
  if (!props || typeof props !== 'object') {
    throw new ValidationError('Dữ liệu người dùng không hợp lệ.', 'user');
  }
  switch (props.role) {
    case UserRole.ADMIN:
      return new AdminUser(props);
    case UserRole.TEACHER:
      return new TeacherUser(props);
    case UserRole.STUDENT:
      return new StudentUser(props);
    default:
      throw new ValidationError(`Không hỗ trợ vai trò: ${props.role}`, 'role');
  }
}
