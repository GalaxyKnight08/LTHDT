import { INotificationObserver } from './INotificationObserver.js';

/**
 * GoF Observer — ConcreteObserver #2:
 * Đồng bộ trạng thái chuông thông báo và toast UI ngay khi có sự kiện mới.
 * Phải detach() khi rời trang để tránh rò rỉ bộ nhớ (Memory Leak).
 */
export class UiSyncObserver extends INotificationObserver {
  #onSyncCallback;

  constructor(onSyncCallback) {
    super();
    this.#onSyncCallback = onSyncCallback;
  }

  update(event) {
    if (typeof this.#onSyncCallback === 'function') {
      this.#onSyncCallback(event);
    }
  }
}
