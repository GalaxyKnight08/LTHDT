/**
 * Client WebSocket nhẹ (giao thức Phoenix Channels v1.0.0) cho Supabase Realtime `postgres_changes`.
 * - Không phụ thuộc thư viện CDN ngoài.
 * - Gửi JWT (`access_token`) để Postgres RLS tự lọc đúng dữ liệu theo người dùng.
 * - Hỗ trợ cập nhật JWT khi refresh, heartbeat định kỳ, tự kết nối lại (backoff) và ngắt sạch khi rời trang.
 */
export class SupabaseRealtimeClient {
  #wsUrl;
  #accessToken;
  #tables;
  #topic;
  #WebSocketImpl;
  #heartbeatMs;
  #socket = null;
  #heartbeatTimer = null;
  #reconnectTimer = null;
  #reconnectAttempts = 0;
  #refCounter = 0;
  #closedManually = false;
  #listeners = new Set();

  constructor({
    url,
    anonKey,
    accessToken = null,
    tables = ['notifications', 'result_discussions'],
    topic = 'realtime:lms-sync',
    heartbeatMs = 25000,
    WebSocketImpl = globalThis.WebSocket,
  } = {}) {
    const cleanUrl = typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '';
    const cleanKey = typeof anonKey === 'string' ? anonKey.trim() : '';
    if (!cleanUrl || !cleanKey || typeof WebSocketImpl !== 'function') {
      this.#wsUrl = '';
      return;
    }
    const wsBase = cleanUrl.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
    this.#wsUrl = `${wsBase}/realtime/v1/websocket?apikey=${encodeURIComponent(cleanKey)}&vsn=1.0.0`;
    this.#accessToken = accessToken || null;
    this.#tables = Array.isArray(tables) ? tables : [];
    this.#topic = topic;
    this.#heartbeatMs = heartbeatMs;
    this.#WebSocketImpl = WebSocketImpl;
  }

  get isSupported() {
    return Boolean(this.#wsUrl) && this.#tables.length > 0;
  }

  #nextRef() {
    this.#refCounter += 1;
    return String(this.#refCounter);
  }

  #send(message) {
    if (!this.#socket || this.#socket.readyState !== 1) return false;
    try {
      this.#socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  #startHeartbeat() {
    this.#stopHeartbeat();
    if (!this.#heartbeatMs || this.#heartbeatMs <= 0) return;
    this.#heartbeatTimer = setInterval(() => {
      this.#send({
        topic: 'phoenix',
        event: 'heartbeat',
        payload: {},
        ref: this.#nextRef(),
      });
    }, this.#heartbeatMs);
  }

  #stopHeartbeat() {
    if (this.#heartbeatTimer) {
      clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = null;
    }
  }

  #scheduleReconnect() {
    if (this.#closedManually || this.#reconnectTimer || !this.isSupported) return;
    const delayMs = Math.min(15000, 1000 * 2 ** this.#reconnectAttempts);
    this.#reconnectAttempts += 1;
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      this.connect();
    }, delayMs);
  }

  #joinChannel() {
    const joinRef = this.#nextRef();
    const postgresChanges = this.#tables.map((table) => ({
      event: '*',
      schema: 'public',
      table,
    }));
    const payload = {
      config: {
        broadcast: { ack: false, self: false },
        presence: { key: '' },
        postgres_changes: postgresChanges,
      },
    };
    if (this.#accessToken) {
      payload.access_token = this.#accessToken;
    }
    this.#send({
      topic: this.#topic,
      event: 'phx_join',
      payload,
      ref: joinRef,
      join_ref: joinRef,
    });
  }

  onChange(callback) {
    if (typeof callback !== 'function') return () => {};
    this.#listeners.add(callback);
    return () => this.#listeners.delete(callback);
  }

  connect() {
    if (!this.isSupported || this.#closedManually) return false;
    if (this.#socket && (this.#socket.readyState === 0 || this.#socket.readyState === 1)) {
      return true;
    }
    let socket;
    try {
      socket = new this.#WebSocketImpl(this.#wsUrl);
    } catch {
      this.#scheduleReconnect();
      return false;
    }
    this.#socket = socket;

    const handleOpen = () => {
      this.#reconnectAttempts = 0;
      this.#joinChannel();
      this.#startHeartbeat();
    };

    const handleMessage = (event) => {
      let msg;
      try {
        msg = typeof event?.data === 'string' ? JSON.parse(event.data) : null;
      } catch {
        return;
      }
      if (!msg || msg.event !== 'postgres_changes') return;
      const data = msg.payload?.data;
      if (!data || !data.table) return;
      const normalized = {
        table: data.table,
        changeType: data.type || '',
        record: data.record ?? null,
        oldRecord: data.old_record ?? null,
      };
      this.#listeners.forEach((cb) => {
        try {
          cb(normalized);
        } catch (err) {
          console.error('[SupabaseRealtimeClient]', err);
        }
      });
    };

    const handleClose = () => {
      this.#stopHeartbeat();
      if (this.#socket === socket) {
        this.#socket = null;
      }
      if (!this.#closedManually) {
        this.#scheduleReconnect();
      }
    };

    if (typeof socket.addEventListener === 'function') {
      socket.addEventListener('open', handleOpen);
      socket.addEventListener('message', handleMessage);
      socket.addEventListener('close', handleClose);
    } else {
      socket.onopen = handleOpen;
      socket.onmessage = handleMessage;
      socket.onclose = handleClose;
    }
    return true;
  }

  updateAccessToken(nextToken) {
    this.#accessToken = nextToken || null;
    if (!this.#accessToken) return;
    this.#send({
      topic: this.#topic,
      event: 'access_token',
      payload: { access_token: this.#accessToken },
      ref: this.#nextRef(),
    });
  }

  close() {
    this.#closedManually = true;
    this.#stopHeartbeat();
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    const socket = this.#socket;
    this.#socket = null;
    this.#listeners.clear();
    if (socket && typeof socket.close === 'function') {
      try {
        socket.close();
      } catch {
        // Bỏ qua lỗi khi socket đã đóng sẵn
      }
    }
  }
}
