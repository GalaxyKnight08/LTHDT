import { AppError } from '../../errors/DomainErrors.js';

/** GoF Observer — Subject Interface */
export class ILmsEventSubject {
  attach(_observer) {
    throw new AppError('Subject phải cài đặt attach(observer).', 'NOT_IMPLEMENTED');
  }

  detach(_observer) {
    throw new AppError('Subject phải cài đặt detach(observer).', 'NOT_IMPLEMENTED');
  }

  async notify(_event) {
    throw new AppError('Subject phải cài đặt notify(event).', 'NOT_IMPLEMENTED');
  }
}

/** GoF Observer — Observer Interface (hỗ trợ cả hàm đồng bộ lẫn async Promise) */
export class INotificationObserver {
  async update(_event) {
    throw new AppError('Observer phải cài đặt update(event).', 'NOT_IMPLEMENTED');
  }
}
