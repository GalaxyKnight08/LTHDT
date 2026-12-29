import { NotificationType } from '../enums/LmsEnums.js';
import { ValidationError } from '../errors/DomainErrors.js';

/**
 * Thực thể T14 (notifications) — Chế độ CRUD tự do theo phân quyền RLS.
 */
export class Notification {
  #id;
  #senderId;
  #recipientId;
  #classId;
  #title;
  #content;
  #type;
  #isRead;
  #readAt;
  #createdAt;

  constructor({
    id,
    senderId = null,
    recipientId,
    classId = null,
    title,
    content,
    type = NotificationType.GENERAL,
    isRead = false,
    readAt = null,
    createdAt = new Date().toISOString(),
  }) {
    if (!id) throw new ValidationError('Thiếu mã thông báo.', 'id');
    if (!recipientId) throw new ValidationError('Thông báo phải có người nhận.', 'recipientId');
    if (typeof title !== 'string' || title.trim().length < 2) {
      throw new ValidationError('Tiêu đề thông báo không được để trống.', 'title');
    }
    if (typeof content !== 'string' || content.trim().length < 2) {
      throw new ValidationError('Nội dung thông báo không được để trống.', 'content');
    }
    if (!Object.values(NotificationType).includes(type)) {
      throw new ValidationError('Loại thông báo không hợp lệ.', 'type');
    }

    this.#id = id;
    this.#senderId = senderId;
    this.#recipientId = recipientId;
    this.#classId = classId;
    this.#title = title.trim();
    this.#content = content.trim();
    this.#type = type;
    this.#isRead = Boolean(isRead);
    this.#readAt = readAt;
    this.#createdAt = createdAt;
  }

  get id() { return this.#id; }
  get senderId() { return this.#senderId; }
  get recipientId() { return this.#recipientId; }
  get classId() { return this.#classId; }
  get title() { return this.#title; }
  get content() { return this.#content; }
  get type() { return this.#type; }
  get isRead() { return this.#isRead; }
  get readAt() { return this.#readAt; }
  get createdAt() { return this.#createdAt; }

  markAsRead(now = new Date().toISOString()) {
    if (!this.#isRead) {
      this.#isRead = true;
      this.#readAt = now;
    }
  }

  toDTO() {
    return {
      id: this.#id,
      senderId: this.#senderId,
      recipientId: this.#recipientId,
      classId: this.#classId,
      title: this.#title,
      content: this.#content,
      type: this.#type,
      isRead: this.#isRead,
      readAt: this.#readAt,
      createdAt: this.#createdAt,
    };
  }
}
