import { ValidationError } from '../../errors/DomainErrors.js';
import { ILmsEventSubject } from './INotificationObserver.js';

/**
 * GoF Observer — ConcreteSubject:
 * Trung tâm phát sự kiện nghiệp vụ LMS (ghi danh, giao bài, chấm điểm, giải đáp, chứng chỉ).
 */
export class LmsEventBus extends ILmsEventSubject {
  #observers = new Set();

  get subscriberCount() {
    return this.#observers.size;
  }

  attach(observer) {
    if (!observer || typeof observer.update !== 'function') {
      throw new ValidationError('Observer không hợp lệ: thiếu phương thức update(event).');
    }
    this.#observers.add(observer);
    return () => this.detach(observer);
  }

  detach(observer) {
    this.#observers.delete(observer);
  }

  async notify(event) {
    const errors = [];
    for (const observer of [...this.#observers]) {
      try {
        await observer.update(event);
      } catch (err) {
        errors.push(err);
      }
    }
    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(
        errors,
        `${errors.length} observer lỗi khi xử lý sự kiện "${event?.type ?? 'unknown'}".`
      );
    }
  }
}
