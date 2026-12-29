import { Notification } from '../domain/entities/Notification.js';
import { NotificationType, UserRole } from '../domain/enums/LmsEnums.js';
import { AuthorizationError, NotFoundError } from '../domain/errors/DomainErrors.js';

/**
 * BLL Service cho F1.5.1 (Thông báo học tập T14 — CRUD theo RLS).
 */
export class NotificationService {
  #notificationRepo;
  #enrollmentRepo;
  #classRepo;
  #userRepo;
  #eventBus;
  #idGenerator;

  constructor({
    notificationRepo,
    enrollmentRepo,
    classRepo,
    userRepo,
    eventBus,
    idGenerator = () => `ntf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
  }) {
    this.#notificationRepo = notificationRepo;
    this.#enrollmentRepo = enrollmentRepo;
    this.#classRepo = classRepo;
    this.#userRepo = userRepo;
    this.#eventBus = eventBus;
    this.#idGenerator = idGenerator;
  }

  async listForUser(actor, { filterUnread = false } = {}) {
    if (!actor) throw new AuthorizationError('Cần đăng nhập để xem thông báo.');
    const [users, classes, notifications] = await Promise.all([
      this.#userRepo.findAll(),
      this.#classRepo.findAll(),
      this.#notificationRepo.findAll(),
    ]);
    const usersById = new Map(users.map((u) => [u.id, u]));
    const classesById = new Map(classes.map((c) => [c.id, c]));

    return notifications
      .filter((n) => {
        if (actor.role !== UserRole.ADMIN && n.recipientId !== actor.id && n.senderId !== actor.id) {
          return false;
        }
        if (actor.role === UserRole.ADMIN && n.recipientId !== actor.id && n.senderId !== actor.id) {
          return false;
        }
        if (filterUnread && n.isRead) return false;
        return true;
      })
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map((n) => ({
        ...n.toDTO(),
        senderName: n.senderId ? (usersById.get(n.senderId)?.fullName ?? 'Người dùng') : 'Hệ thống (Tự động C*)',
        classCode: n.classId ? (classesById.get(n.classId)?.classCode ?? '') : 'Toàn hệ thống',
      }));
  }

  async getUnreadCount(actor) {
    if (!actor) return 0;
    return (await this.#notificationRepo.findAll())
      .filter((n) => n.recipientId === actor.id && !n.isRead).length;
  }

  async sendToClass(actor, { classId, title, content }) {
    if (!actor || actor.role === UserRole.STUDENT) {
      throw new AuthorizationError('Chỉ Admin hoặc Giảng viên mới được gửi thông báo tới lớp học.');
    }
    const cls = await this.#classRepo.findById(classId);
    if (!cls) throw new NotFoundError('lớp học', classId);
    if (actor.role === UserRole.TEACHER && cls.teacherId !== actor.id) {
      throw new AuthorizationError('Giảng viên chỉ được gửi thông báo cho lớp mình phụ trách.');
    }

    const recipients = (await this.#enrollmentRepo.findAll())
      .filter((e) => e.classId === classId && e.status !== 'DROPPED')
      .map((e) => e.studentId);

    const created = [];
    for (const recipientId of recipients) {
      const notif = new Notification({
        id: this.#idGenerator(),
        senderId: actor.id,
        recipientId,
        classId,
        title,
        content,
        type: NotificationType.GENERAL,
      });
      const saved = await this.#notificationRepo.insert(notif);
      created.push((saved ?? notif).toDTO());
    }

    await this.#eventBus?.notify({
      type: 'MANUAL_NOTIFICATION_SENT',
      senderId: actor.id,
      classId,
      count: created.length,
    });
    return created;
  }

  /**
   * Gửi nhắc nhở nhóm có chọn lọc (F1.5.3 — Canvas-style "Message Students Who...").
   * Lưu vào T14 hiện có, kiểm tra quyền lớp của Giảng viên và loại trùng cặp (recipientId, classId).
   */
  async sendTargetedReminders(actor, { targets = [], title, content } = {}) {
    if (!actor || actor.role === UserRole.STUDENT) {
      throw new AuthorizationError('Chỉ Admin hoặc Giảng viên mới được gửi nhắc nhở tới học viên.');
    }
    const deduped = [];
    const seen = new Set();
    for (const t of Array.isArray(targets) ? targets : []) {
      const recipientId = t?.recipientId;
      const classId = t?.classId;
      if (!recipientId || !classId) continue;
      const key = `${recipientId}|${classId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push({ recipientId, classId });
    }
    if (deduped.length === 0) return [];

    const uniqueClassIds = [...new Set(deduped.map((t) => t.classId))];
    for (const cid of uniqueClassIds) {
      const cls = await this.#classRepo.findById(cid);
      if (!cls) throw new NotFoundError('lớp học', cid);
      if (actor.role === UserRole.TEACHER && cls.teacherId !== actor.id) {
        throw new AuthorizationError('Giảng viên chỉ được gửi nhắc nhở cho học viên thuộc lớp mình phụ trách.');
      }
    }

    const created = [];
    for (const { recipientId, classId } of deduped) {
      const notif = new Notification({
        id: this.#idGenerator(),
        senderId: actor.id,
        recipientId,
        classId,
        title,
        content,
        type: NotificationType.GENERAL,
      });
      const saved = await this.#notificationRepo.insert(notif);
      created.push((saved ?? notif).toDTO());
    }

    await this.#eventBus?.notify({
      type: 'MANUAL_NOTIFICATION_SENT',
      senderId: actor.id,
      classId: uniqueClassIds.length === 1 ? uniqueClassIds[0] : null,
      count: created.length,
    });
    return created;
  }

  async markRead(actor, notificationId) {
    const notif = await this.#notificationRepo.findById(notificationId);
    if (!notif) throw new NotFoundError('thông báo', notificationId);
    if (notif.recipientId !== actor.id && actor.role !== UserRole.ADMIN) {
      throw new AuthorizationError('Bạn không có quyền đánh dấu đã đọc thông báo này.');
    }
    notif.markAsRead();
    await this.#notificationRepo.update(notif);
    await this.#eventBus?.notify({ type: 'NOTIFICATION_READ', notificationId });
    return notif.toDTO();
  }

  static canDelete(actor, notification) {
    if (!actor || !notification) return false;
    if (actor.role === UserRole.ADMIN) return true;
    if (actor.role === UserRole.TEACHER) return notification.senderId === actor.id;
    if (actor.role === UserRole.STUDENT) return notification.recipientId === actor.id;
    return false;
  }

  async deleteNotification(actor, notificationId) {
    const notif = await this.#notificationRepo.findById(notificationId);
    if (!notif) throw new NotFoundError('thông báo', notificationId);
    if (!NotificationService.canDelete(actor, notif)) {
      const msg =
        actor?.role === UserRole.TEACHER
          ? 'Giảng viên chỉ được xóa thông báo do chính mình gửi đi.'
          : actor?.role === UserRole.STUDENT
            ? 'Học viên chỉ được xóa thông báo mình đã nhận.'
            : 'Bạn không có quyền xóa thông báo này.';
      throw new AuthorizationError(msg);
    }
    await this.#notificationRepo.deleteById(notificationId);
    await this.#eventBus?.notify({ type: 'NOTIFICATION_DELETED', notificationId });
    return true;
  }
}
