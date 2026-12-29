import { Notification } from '../../entities/Notification.js';
import { NotificationType } from '../../enums/LmsEnums.js';
import { INotificationObserver } from './INotificationObserver.js';

/**
 * GoF Observer — ConcreteObserver #1:
 * Tự động tạo bản ghi C* vào T14 (notifications) mỗi khi phát sinh sự kiện từ các chức năng
 * F1.2.3 (Ghi danh), F1.4.1 (Giao bài), F1.4.4 (Chấm điểm), F1.4.5 (Giải đáp), F1.4.6 (Chứng chỉ).
 */
export class NotificationObserver extends INotificationObserver {
  #notificationRepo;
  #idGenerator;

  constructor(
    notificationRepo,
    idGenerator = () =>
      `notif-${typeof globalThis.crypto?.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`
  ) {
    super();
    this.#notificationRepo = notificationRepo;
    this.#idGenerator = idGenerator;
  }

  async update(event) {
    if (!event || typeof event !== 'object' || event.persistedByRpc) return null;
    const template = NotificationObserver.buildNotificationTemplate(event);
    if (!template) return null;

    const rawIds = Array.isArray(event.recipientIds) && event.recipientIds.length > 0
      ? event.recipientIds
      : (event.recipientId ? [event.recipientId] : []);
    const recipientIds = [...new Set(rawIds.filter(Boolean))];

    const created = [];
    for (const recipientId of recipientIds) {
      const notif = new Notification({
        id: this.#idGenerator(),
        senderId: event.senderId ?? null,
        recipientId,
        classId: event.classId ?? null,
        title: template.title,
        content: template.content,
        type: template.type,
        isRead: false,
      });
      await this.#notificationRepo.insert(notif);
      created.push(notif);
    }
    return created;
  }

  static buildNotificationTemplate(event) {
    switch (event.type) {
      case 'ENROLLMENT_CREATED': {
        const label = event.classCode && event.className
          ? `${event.classCode} (${event.className})`
          : (event.classCode || event.className || 'học mới');
        return {
          type: NotificationType.ENROLLMENT,
          title: event.className ? `Ghi danh lớp ${event.className}` : 'Ghi danh lớp học mới',
          content: `Bạn đã được ghi danh vào lớp ${label}.`,
        };
      }
      case 'ASSESSMENT_PUBLISHED': {
        const titlePart = event.assessmentTitle ? `Bài kiểm tra/bài tập mới: ${event.assessmentTitle}` : 'Bài kiểm tra/bài tập mới';
        const namePart = event.assessmentTitle ? ` "${event.assessmentTitle}"` : '';
        const duePart = event.dueAtDisplay ? ` với hạn nộp ${event.dueAtDisplay}` : '';
        return {
          type: NotificationType.ASSESSMENT,
          title: titlePart,
          content: `Giảng viên đã giao bài mới${namePart}${duePart}.`,
        };
      }
      case 'RESULT_GRADED': {
        const rawScore = event.averageScore;
        const scorePart = rawScore !== null && rawScore !== undefined && Number.isFinite(Number(rawScore))
          ? `. Điểm Overall: ${Number(rawScore).toFixed(1)}/10`
          : '';
        const revisionPart = event.revisionCount > 0 ? ` (cập nhật lần ${event.revisionCount})` : '';
        return {
          type: NotificationType.GRADED,
          title: event.assessmentTitle ? `Đã có điểm: ${event.assessmentTitle}` : 'Đã có điểm bài làm',
          content: `Bài nộp của bạn đã được chấm${scorePart}${revisionPart}.`,
        };
      }
      case 'DISCUSSION_REPLIED': {
        const target = event.assessmentTitle ? ` về "${event.assessmentTitle}"` : ' về kết quả bài làm';
        const preview = event.preview ? `: ${event.preview}` : '.';
        return {
          type: NotificationType.DISCUSSION,
          title: event.assessmentTitle ? `Phản hồi: ${event.assessmentTitle}` : 'Phản hồi thắc mắc mới',
          content: `${event.senderName || 'Người dùng'} vừa gửi tin nhắn trao đổi${target}${preview}`,
        };
      }
      case 'CERTIFICATE_ISSUED':
        return {
          type: NotificationType.CERTIFICATE,
          title: event.certCode ? `Cấp chứng chỉ ${event.certCode}` : 'Cấp chứng chỉ hoàn thành',
          content: event.courseName
            ? `Chúc mừng bạn đã được cấp chứng chỉ hoàn thành khóa học ${event.courseName}.`
            : 'Chúc mừng bạn đã được cấp chứng chỉ hoàn thành khóa học.',
        };
      case 'CERTIFICATE_REVOKED': {
        const codePart = event.certCode ? ` ${event.certCode}` : '';
        const reasonPart = event.reason ? ` Lý do: ${event.reason}.` : '';
        return {
          type: NotificationType.CERTIFICATE,
          title: `Thu hồi chứng chỉ${codePart}`,
          content: `Chứng chỉ${codePart} đã bị thu hồi.${reasonPart}`,
        };
      }
      default:
        return null;
    }
  }
}
