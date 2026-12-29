import {
  AppError,
  AuthorizationError,
  BusinessRuleError,
  NotFoundError,
  ValidationError,
} from '../../domain/errors/DomainErrors.js';

function isJwtExpiredResponse(status, body) {
  const sqlCode = typeof body?.code === 'string' ? body.code : '';
  const errorCode = body?.error_code || sqlCode || '';
  const message = String(body?.message || body?.msg || body?.error_description || body?.error || '');
  return (
    errorCode === 'PGRST303' ||
    (status === 401 && /jwt expired|invalid jwt|token.*expired|bad_jwt/i.test(message)) ||
    /jwt expired/i.test(message)
  );
}

function isSessionNotFoundResponse(body) {
  const errorCode = body?.error_code || (typeof body?.code === 'string' ? body.code : '') || '';
  const message = String(body?.message || body?.msg || body?.error_description || body?.error || '');
  return errorCode === 'session_not_found' || /session from session_id claim.*does not exist/i.test(message);
}

function mapSupabaseError(status, body) {
  const sqlCode = typeof body?.code === 'string' ? body.code : '';
  const errorCode = body?.error_code || sqlCode || '';
  const message =
    body?.message ||
    body?.msg ||
    body?.error_description ||
    body?.error ||
    `Lỗi Supabase (${status})`;

  if (isJwtExpiredResponse(status, body)) {
    const err = new AuthorizationError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
    err.code = 'JWT_EXPIRED';
    return err;
  }
  if (isSessionNotFoundResponse(body)) {
    const err = new AuthorizationError('Phiên đăng nhập không còn hiệu lực. Vui lòng đăng nhập lại.');
    err.code = 'SESSION_NOT_FOUND';
    return err;
  }
  if (errorCode === 'invalid_credentials' || /invalid login credentials/i.test(message)) {
    return new AuthorizationError('Số điện thoại hoặc mật khẩu không chính xác.');
  }
  if (errorCode === 'user_banned') {
    return new AuthorizationError('Tài khoản hiện đang bị khóa. Vui lòng liên hệ Quản trị viên.');
  }
  if (errorCode === 'email_not_confirmed') {
    return new AuthorizationError('Tài khoản chưa được kích hoạt xác nhận.');
  }
  if (errorCode === 'same_password') {
    return new ValidationError('Mật khẩu mới phải khác mật khẩu hiện tại.', 'newPassword');
  }
  if (errorCode === 'weak_password') {
    return new ValidationError('Mật khẩu chưa đủ mạnh. Vui lòng chọn mật khẩu tối thiểu 8 ký tự.', 'newPassword');
  }
  if (errorCode === 'mfa_verification_failed' || /invalid totp code/i.test(message)) {
    return new ValidationError('Mã OTP 6 số không đúng hoặc đã hết hạn. Vui lòng kiểm tra giờ điện thoại và thử lại.', 'otp');
  }
  if (errorCode === 'mfa_challenge_expired' || /challenge.*expired/i.test(message)) {
    return new ValidationError('Phiên xác nhận OTP đã hết hạn. Vui lòng thử lại.', 'otp');
  }
  if (errorCode === 'mfa_factor_name_conflict' || /friendly name.*already exists/i.test(message)) {
    return new BusinessRuleError('Đã tồn tại thiết bị xác thực cùng tên. Vui lòng gỡ thiết bị cũ trước.', 'MFA_FACTOR_CONFLICT');
  }
  if (errorCode === 'insufficient_aal') {
    return new AuthorizationError('Tài khoản Admin đang bật xác thực 2 lớp. Vui lòng xác minh mã OTP.');
  }
  if (sqlCode === '42501' || status === 401 || status === 403) {
    return new AuthorizationError(message);
  }
  if (sqlCode === 'P0002' || status === 404) {
    return new NotFoundError('bản ghi', message);
  }
  if (sqlCode === '23505' || sqlCode === '23514' || status === 409) {
    return new BusinessRuleError(message, errorCode || 'SUPABASE_BUSINESS_RULE');
  }
  if (sqlCode === '22P02' || status === 400) {
    return new ValidationError(message, errorCode || 'SUPABASE_VALIDATION');
  }
  return new AppError(message, errorCode || `SUPABASE_HTTP_${status}`, { status });
}

/**
 * Client HTTP nhẹ, không phụ thuộc CDN ngoài cho Supabase Auth / PostgREST / RPC / Edge Functions.
 * Hoạt động đồng nhất trên trình duyệt và Node.js (có thể inject fetchImpl để kiểm thử).
 * Tự động làm mới accessToken bằng refreshToken khi JWT hết hạn (dedupe các gọi đồng thời).
 */
export class SupabaseClient {
  #url;
  #anonKey;
  #fetch;
  #accessToken = null;
  #refreshToken = null;
  #onSessionRefreshed = null;
  #onSessionExpired = null;
  #refreshPromise = null;

  constructor({
    url,
    anonKey,
    fetchImpl = null,
    accessToken = null,
    refreshToken = null,
    onSessionRefreshed = null,
    onSessionExpired = null,
  } = {}) {
    const cleanUrl = typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '';
    const cleanKey = typeof anonKey === 'string' ? anonKey.trim() : '';
    if (!cleanUrl || !cleanKey) {
      throw new AppError(
        'Thiếu cấu hình Supabase (url hoặc anonKey) để khởi tạo chế độ "supabase".',
        'SUPABASE_CONFIG_MISSING'
      );
    }
    this.#url = cleanUrl;
    this.#anonKey = cleanKey;
    this.#fetch = fetchImpl ?? globalThis.fetch?.bind(globalThis);
    if (typeof this.#fetch !== 'function') {
      throw new AppError('Môi trường hiện tại không hỗ trợ fetch().', 'FETCH_UNAVAILABLE');
    }
    this.#accessToken = accessToken || null;
    this.#refreshToken = refreshToken || null;
    this.#onSessionRefreshed = typeof onSessionRefreshed === 'function' ? onSessionRefreshed : null;
    this.#onSessionExpired = typeof onSessionExpired === 'function' ? onSessionExpired : null;
  }

  get url() { return this.#url; }
  get accessToken() { return this.#accessToken; }
  get refreshToken() { return this.#refreshToken; }

  setAccessToken(token) {
    this.#accessToken = token || null;
  }

  setSessionTokens({ accessToken = null, refreshToken = undefined } = {}) {
    this.#accessToken = accessToken || null;
    if (refreshToken !== undefined) this.#refreshToken = refreshToken || null;
  }

  #headers(extra = {}, overrideBearer = undefined) {
    const bearer = overrideBearer !== undefined ? overrideBearer : (this.#accessToken || this.#anonKey);
    return {
      apikey: this.#anonKey,
      Authorization: `Bearer ${bearer}`,
      'Content-Type': 'application/json',
      ...extra,
    };
  }

  async #tryRefreshAccessToken() {
    if (!this.#refreshToken) return false;
    if (this.#refreshPromise) return this.#refreshPromise;

    this.#refreshPromise = (async () => {
      try {
        const data = await this.authRefreshSession(this.#refreshToken);
        return Boolean(data?.access_token);
      } catch {
        return false;
      } finally {
        this.#refreshPromise = null;
      }
    })();

    return this.#refreshPromise;
  }

  async #request(path, { method = 'GET', body = undefined, headers = {}, bearer = undefined, _retried = false } = {}) {
    const response = await this.#fetch(`${this.#url}${path}`, {
      method,
      headers: this.#headers(headers, bearer),
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const text = await response.text();
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { message: text };
      }
    }

    if (!response.ok) {
      if (
        !path.startsWith('/auth/v1/logout') &&
        !path.startsWith('/auth/v1/token') &&
        isSessionNotFoundResponse(parsed)
      ) {
        const invalidErr = mapSupabaseError(response.status, parsed);
        this.#onSessionExpired?.(invalidErr);
        throw invalidErr;
      }
      const canRetryAuth =
        !_retried &&
        bearer === undefined &&
        !path.startsWith('/auth/v1/token') &&
        isJwtExpiredResponse(response.status, parsed);
      if (canRetryAuth) {
        const refreshed = await this.#tryRefreshAccessToken();
        if (refreshed) {
          return this.#request(path, { method, body, headers, bearer, _retried: true });
        }
        const expiredErr = mapSupabaseError(response.status, parsed);
        this.#onSessionExpired?.(expiredErr);
        throw expiredErr;
      }
      throw mapSupabaseError(response.status, parsed);
    }
    return parsed;
  }

  static decodeJwtPayload(token) {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length < 2) return null;
    try {
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const raw = typeof globalThis.atob === 'function'
        ? globalThis.atob(padded)
        : globalThis.Buffer?.from(padded, 'base64').toString('utf8');
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  getCurrentAal(accessToken = this.#accessToken) {
    return SupabaseClient.decodeJwtPayload(accessToken)?.aal || 'aal1';
  }

  async authSignInWithPassword(email, password, { updateSession = true } = {}) {
    const data = await this.#request('/auth/v1/token?grant_type=password', {
      method: 'POST',
      body: { email, password },
      bearer: this.#anonKey,
    });
    if (updateSession && data?.access_token) {
      this.setSessionTokens({
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? null,
      });
    }
    return data;
  }

  async authMfaEnroll({ factorType = 'totp', friendlyName = 'LexisEdu Admin', accessToken = this.#accessToken } = {}) {
    return this.#request('/auth/v1/factors', {
      method: 'POST',
      body: { factor_type: factorType, friendly_name: friendlyName },
      bearer: accessToken,
    });
  }

  async authMfaListFactors(accessToken = this.#accessToken) {
    const user = await this.authGetUser(accessToken);
    return Array.isArray(user?.factors) ? user.factors : [];
  }

  async authMfaChallenge(factorId, accessToken = this.#accessToken) {
    return this.#request(`/auth/v1/factors/${encodeURIComponent(String(factorId))}/challenge`, {
      method: 'POST',
      body: {},
      bearer: accessToken,
    });
  }

  async authMfaVerify(factorId, challengeId, code, { accessToken = this.#accessToken, updateSession = true } = {}) {
    const data = await this.#request(`/auth/v1/factors/${encodeURIComponent(String(factorId))}/verify`, {
      method: 'POST',
      body: { challenge_id: challengeId, code: String(code || '').trim() },
      bearer: accessToken,
    });
    if (updateSession && data?.access_token) {
      this.setSessionTokens({
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? this.#refreshToken ?? null,
      });
      this.#onSessionRefreshed?.(data);
    }
    return data;
  }

  async authMfaUnenroll(factorId, accessToken = this.#accessToken) {
    return this.#request(`/auth/v1/factors/${encodeURIComponent(String(factorId))}`, {
      method: 'DELETE',
      bearer: accessToken,
    });
  }

  async authRefreshSession(refreshToken) {
    const data = await this.#request('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      body: { refresh_token: refreshToken },
      bearer: this.#anonKey,
    });
    if (data?.access_token) {
      this.setSessionTokens({
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? refreshToken,
      });
      this.#onSessionRefreshed?.(data);
    }
    return data;
  }

  async authGetUser(accessToken = this.#accessToken) {
    return this.#request('/auth/v1/user', {
      method: 'GET',
      bearer: accessToken,
    });
  }

  async authUpdatePassword(newPassword, accessToken = this.#accessToken) {
    return this.#request('/auth/v1/user', {
      method: 'PUT',
      body: { password: newPassword },
      bearer: accessToken,
    });
  }

  async authSignOut(accessToken = this.#accessToken) {
    try {
      await this.#request('/auth/v1/logout?scope=local', {
        method: 'POST',
        bearer: accessToken,
      });
    } finally {
      this.setAccessToken(null);
    }
  }

  async select(table, queryString = 'select=*') {
    const qs = queryString ? `?${queryString.replace(/^\?/, '')}` : '';
    return (await this.#request(`/rest/v1/${encodeURIComponent(table)}${qs}`)) ?? [];
  }

  async insert(table, payload) {
    const rows = await this.#request(`/rest/v1/${encodeURIComponent(table)}`, {
      method: 'POST',
      body: payload,
      headers: { Prefer: 'return=representation' },
    });
    return Array.isArray(rows) ? rows[0] ?? null : rows;
  }

  async updateById(table, id, payload) {
    const encodedId = encodeURIComponent(String(id));
    const rows = await this.#request(`/rest/v1/${encodeURIComponent(table)}?id=eq.${encodedId}`, {
      method: 'PATCH',
      body: payload,
      headers: { Prefer: 'return=representation' },
    });
    return Array.isArray(rows) ? rows[0] ?? null : rows;
  }

  async deleteById(table, id) {
    const encodedId = encodeURIComponent(String(id));
    const rows = await this.#request(`/rest/v1/${encodeURIComponent(table)}?id=eq.${encodedId}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=representation' },
    });
    return Array.isArray(rows) ? rows.length > 0 : Boolean(rows);
  }

  async rpc(fnName, params = {}) {
    return this.#request(`/rest/v1/rpc/${encodeURIComponent(fnName)}`, {
      method: 'POST',
      body: params,
    });
  }

  async invokeFunction(fnName, body = {}) {
    return this.#request(`/functions/v1/${encodeURIComponent(fnName)}`, {
      method: 'POST',
      body,
    });
  }

  #encodeStoragePath(objectPath) {
    return String(objectPath || '')
      .replace(/^\/+/, '')
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
  }

  storageAuthenticatedUrl(bucket, objectPath) {
    return `${this.#url}/storage/v1/object/authenticated/${encodeURIComponent(bucket)}/${this.#encodeStoragePath(objectPath)}`;
  }

  async storageUpload(bucket, objectPath, fileOrBlob, { contentType = null, upsert = true, _retried = false } = {}) {
    const encodedPath = this.#encodeStoragePath(objectPath);
    const mime = (contentType || fileOrBlob?.type || 'application/octet-stream').split(';')[0].trim();
    const response = await this.#fetch(
      `${this.#url}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`,
      {
        method: 'POST',
        headers: {
          apikey: this.#anonKey,
          Authorization: `Bearer ${this.#accessToken || this.#anonKey}`,
          'Content-Type': mime || 'application/octet-stream',
          'x-upsert': upsert ? 'true' : 'false',
        },
        body: fileOrBlob,
      }
    );
    const text = await response.text();
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { message: text };
      }
    }
    if (!response.ok) {
      if (!_retried && isJwtExpiredResponse(response.status, parsed)) {
        const refreshed = await this.#tryRefreshAccessToken();
        if (refreshed) {
          return this.storageUpload(bucket, objectPath, fileOrBlob, { contentType, upsert, _retried: true });
        }
        const expiredErr = mapSupabaseError(response.status, parsed);
        this.#onSessionExpired?.(expiredErr);
        throw expiredErr;
      }
      throw mapSupabaseError(response.status, parsed);
    }
    return {
      bucket,
      path: String(objectPath).replace(/^\/+/, ''),
      contentType: mime,
      authenticatedUrl: this.storageAuthenticatedUrl(bucket, objectPath),
      response: parsed,
    };
  }

  async storageCreateSignedUrl(bucket, objectPath, expiresInSec = 3600) {
    const encodedPath = this.#encodeStoragePath(objectPath);
    const data = await this.#request(
      `/storage/v1/object/sign/${encodeURIComponent(bucket)}/${encodedPath}`,
      {
        method: 'POST',
        body: { expiresIn: expiresInSec },
      }
    );
    const signedPath = data?.signedURL || data?.signedUrl || '';
    if (!signedPath) {
      throw new AppError('Không lấy được đường dẫn ký tạm thời từ Supabase Storage.', 'STORAGE_SIGN_FAILED');
    }
    if (/^https?:\/\//i.test(signedPath)) return signedPath;
    if (signedPath.startsWith('/storage/v1/')) return `${this.#url}${signedPath}`;
    return `${this.#url}/storage/v1${signedPath.startsWith('/') ? '' : '/'}${signedPath}`;
  }

  async storageRemove(bucket, objectPaths = []) {
    const prefixes = (Array.isArray(objectPaths) ? objectPaths : [objectPaths])
      .map((p) => String(p || '').replace(/^\/+/, ''))
      .filter(Boolean);
    if (prefixes.length === 0) return [];
    return this.#request(`/storage/v1/object/${encodeURIComponent(bucket)}`, {
      method: 'DELETE',
      body: { prefixes },
    });
  }
}
