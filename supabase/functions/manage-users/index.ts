import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const VALID_ROLES = new Set(['ADMIN', 'TEACHER', 'STUDENT']);
const SYNTHETIC_DOMAIN = 'noreply.internal';

function jsonResponse(status: number, payload: Record<string, unknown>) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
    },
  });
}

function normalizePhone(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let cleaned = raw.replace(/[\s.\-()]/g, '');
  if (cleaned.startsWith('+84') && /^\+84[0-9]{9,10}$/.test(cleaned)) {
    cleaned = `0${cleaned.slice(3)}`;
  } else if (cleaned.startsWith('84') && /^84[0-9]{9,10}$/.test(cleaned)) {
    cleaned = `0${cleaned.slice(2)}`;
  }
  return cleaned;
}

function validatePhone(raw: unknown): string | null {
  const normalized = normalizePhone(raw);
  return /^0[0-9]{9,10}$/.test(normalized) ? normalized : null;
}

function buildAuthEmail(phone: string): string {
  return `${phone}@${SYNTHETIC_DOMAIN}`;
}

function decodeJwtAal(bearerToken: string): string {
  const parts = bearerToken.split('.');
  if (parts.length < 2) return 'aal1';
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    return payload?.aal === 'aal2' ? 'aal2' : 'aal1';
  } catch {
    return 'aal1';
  }
}

async function hasVerifiedMfaFactor(
  adminClient: ReturnType<typeof createClient>,
  authUser: { id: string; factors?: Array<{ status?: string }> }
): Promise<boolean> {
  if (Array.isArray(authUser.factors)) {
    return authUser.factors.some((f) => f?.status === 'verified');
  }
  const { data, error } = await adminClient.auth.admin.mfa.listFactors({
    userId: authUser.id,
  });
  if (error) {
    throw error;
  }
  const factors = Array.isArray(data?.factors) ? data.factors : [];
  return factors.some((f) => f?.status === 'verified');
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Chỉ hỗ trợ phương thức POST.' });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const authHeader = req.headers.get('Authorization') ?? '';

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return jsonResponse(500, { error: 'Thiếu cấu hình môi trường Supabase trên server.' });
  }
  if (!authHeader.startsWith('Bearer ')) {
    return jsonResponse(401, { error: 'Thiếu mã xác thực phiên đăng nhập.' });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const adminClient = createClient(supabaseUrl, serviceRoleKey);

  const { data: authData, error: authErr } = await userClient.auth.getUser();
  if (authErr || !authData?.user) {
    return jsonResponse(401, { error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' });
  }

  const { data: caller, error: callerErr } = await adminClient
    .from('users')
    .select('id, auth_uid, email, full_name, role, phone, status')
    .eq('auth_uid', authData.user.id)
    .single();

  if (callerErr || !caller || caller.status !== 'ACTIVE') {
    return jsonResponse(403, { error: 'Tài khoản không tồn tại hoặc đang bị khóa.' });
  }

  // Đồng bộ quy tắc công tắc MFA với private.app_is_admin():
  // Admin đang có factor verified bắt buộc phải mang JWT aal2 (tắt MFA -> không có factor verified -> vẫn cho phép aal1).
  if (caller.role === 'ADMIN') {
    const bearerToken = authHeader.slice('Bearer '.length).trim();
    if (decodeJwtAal(bearerToken) !== 'aal2') {
      try {
        const mfaEnabled = await hasVerifiedMfaFactor(adminClient, authData.user);
        if (mfaEnabled) {
          return jsonResponse(403, {
            error: 'Tài khoản Admin đang bật xác thực 2 lớp. Vui lòng xác minh mã OTP trước khi thực hiện thao tác này.',
            error_code: 'insufficient_aal',
          });
        }
      } catch (mfaErr) {
        return jsonResponse(500, {
          error: mfaErr instanceof Error ? mfaErr.message : 'Không kiểm tra được trạng thái xác thực 2 lớp của Admin.',
        });
      }
    }
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu JSON không hợp lệ.' });
  }

  const action = String(body.action ?? '').trim();

  try {
    if (action === 'create_user') {
      if (caller.role !== 'ADMIN') {
        return jsonResponse(403, { error: 'Chỉ Quản trị viên mới được cấp tài khoản mới.' });
      }
      const phone = validatePhone(body.phone);
      const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
      const role = typeof body.role === 'string' ? body.role.trim().toUpperCase() : '';
      const initialPassword = typeof body.initialPassword === 'string' ? body.initialPassword : '';

      if (!phone) return jsonResponse(400, { error: 'Số điện thoại phải gồm 10–11 chữ số và bắt đầu bằng số 0.' });
      if (fullName.length < 2) return jsonResponse(400, { error: 'Họ và tên phải có ít nhất 2 ký tự.' });
      if (!VALID_ROLES.has(role)) return jsonResponse(400, { error: 'Vai trò người dùng không hợp lệ.' });
      if (initialPassword.length < 8) return jsonResponse(400, { error: 'Mật khẩu khởi tạo phải tối thiểu 8 ký tự.' });

      const email = buildAuthEmail(phone);
      const { data: dupRow } = await adminClient
        .from('users')
        .select('id')
        .or(`phone.eq.${phone},email.eq.${email}`)
        .limit(1);
      if (dupRow && dupRow.length > 0) {
        return jsonResponse(409, { error: `Số điện thoại "${phone}" đã tồn tại trên hệ thống.` });
      }

      const { data: createdAuth, error: createAuthErr } = await adminClient.auth.admin.createUser({
        email,
        password: initialPassword,
        email_confirm: true,
        user_metadata: { full_name: fullName, role, phone },
      });
      if (createAuthErr || !createdAuth?.user) {
        return jsonResponse(400, { error: createAuthErr?.message ?? 'Không thể tạo tài khoản Supabase Auth.' });
      }

      const { data: insertedUser, error: insertErr } = await adminClient
        .from('users')
        .insert({
          auth_uid: createdAuth.user.id,
          email,
          full_name: fullName,
          role,
          phone,
          status: 'ACTIVE',
        })
        .select('id, auth_uid, email, full_name, role, phone, avatar_url, status, created_at')
        .single();

      if (insertErr || !insertedUser) {
        await adminClient.auth.admin.deleteUser(createdAuth.user.id);
        return jsonResponse(400, { error: insertErr?.message ?? 'Không thể lưu hồ sơ người dùng (đã hoàn tác Auth).' });
      }

      return jsonResponse(201, { user: insertedUser });
    }

    if (action === 'update_user_phone') {
      const targetUserId = typeof body.userId === 'string' && body.userId.trim() ? body.userId.trim() : caller.id;
      const isSelf = targetUserId === caller.id;
      const isAdmin = caller.role === 'ADMIN';
      if (!isSelf && !isAdmin) {
        return jsonResponse(403, { error: 'Bạn không có quyền cập nhật số điện thoại của tài khoản khác.' });
      }

      const { data: target, error: targetErr } = await adminClient
        .from('users')
        .select('id, auth_uid, email, full_name, role, phone, avatar_url, status, created_at')
        .eq('id', targetUserId)
        .single();
      if (targetErr || !target) {
        return jsonResponse(404, { error: 'Không tìm thấy tài khoản cần cập nhật.' });
      }
      if (!target.auth_uid) {
        return jsonResponse(409, { error: 'Tài khoản chưa liên kết Supabase Auth.' });
      }

      const updateFields: Record<string, unknown> = {};
      let nextEmail = target.email;
      let phoneChanged = false;

      if (body.phone !== undefined) {
        const phone = validatePhone(body.phone);
        if (!phone) return jsonResponse(400, { error: 'Số điện thoại phải gồm 10–11 chữ số và bắt đầu bằng số 0.' });
        if (phone !== target.phone) {
          const { data: dupRow } = await adminClient
            .from('users')
            .select('id')
            .neq('id', target.id)
            .or(`phone.eq.${phone},email.eq.${buildAuthEmail(phone)}`)
            .limit(1);
          if (dupRow && dupRow.length > 0) {
            return jsonResponse(409, { error: `Số điện thoại "${phone}" đã được sử dụng bởi tài khoản khác.` });
          }
          nextEmail = buildAuthEmail(phone);
          updateFields.phone = phone;
          updateFields.email = nextEmail;
          phoneChanged = true;
        }
      }

      if (body.fullName !== undefined) {
        const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
        if (fullName.length < 2) return jsonResponse(400, { error: 'Họ và tên phải có ít nhất 2 ký tự.' });
        updateFields.full_name = fullName;
      }

      if (body.avatarUrl !== undefined && isSelf) {
        if (body.avatarUrl === null || body.avatarUrl === '') {
          updateFields.avatar_url = null;
        } else if (typeof body.avatarUrl === 'string' && /^(https?:\/\/|\/|\.\/|\.\.\/|data:image\/)/i.test(body.avatarUrl.trim())) {
          updateFields.avatar_url = body.avatarUrl.trim();
        } else {
          return jsonResponse(400, { error: 'Đường dẫn ảnh đại diện không hợp lệ.' });
        }
      }

      if (body.role !== undefined) {
        if (!isAdmin) {
          return jsonResponse(403, { error: 'Chỉ Quản trị viên mới được đổi vai trò.' });
        }
        const nextRole = String(body.role).trim().toUpperCase();
        if (!VALID_ROLES.has(nextRole)) {
          return jsonResponse(400, { error: 'Vai trò người dùng không hợp lệ.' });
        }
        if (isSelf && nextRole !== 'ADMIN') {
          return jsonResponse(400, { error: 'Không thể tự hạ vai trò Admin của chính bạn.' });
        }
        updateFields.role = nextRole;
      }

      if (Object.keys(updateFields).length === 0) {
        return jsonResponse(200, { user: target });
      }

      if (phoneChanged) {
        const { error: authUpdateErr } = await adminClient.auth.admin.updateUserById(target.auth_uid, {
          email: nextEmail,
          email_confirm: true,
        });
        if (authUpdateErr) {
          return jsonResponse(400, { error: authUpdateErr.message ?? 'Không thể cập nhật email đăng nhập trên Supabase Auth.' });
        }
      }

      const { data: updatedUser, error: dbUpdateErr } = await adminClient
        .from('users')
        .update(updateFields)
        .eq('id', target.id)
        .select('id, auth_uid, email, full_name, role, phone, avatar_url, status, created_at')
        .single();

      if (dbUpdateErr || !updatedUser) {
        if (phoneChanged) {
          await adminClient.auth.admin.updateUserById(target.auth_uid, {
            email: target.email,
            email_confirm: true,
          });
        }
        return jsonResponse(400, { error: dbUpdateErr?.message ?? 'Không thể cập nhật hồ sơ (đã hoàn tác Auth).' });
      }

      return jsonResponse(200, { user: updatedUser });
    }

    if (action === 'reset_password') {
      if (caller.role !== 'ADMIN') {
        return jsonResponse(403, { error: 'Chỉ Quản trị viên mới được đặt lại mật khẩu tài khoản.' });
      }
      const targetUserId = typeof body.userId === 'string' ? body.userId.trim() : '';
      const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
      if (!targetUserId) return jsonResponse(400, { error: 'Thiếu mã tài khoản cần đặt lại mật khẩu.' });
      if (newPassword.length < 8) return jsonResponse(400, { error: 'Mật khẩu mới phải tối thiểu 8 ký tự.' });

      const { data: target, error: targetErr } = await adminClient
        .from('users')
        .select('id, auth_uid')
        .eq('id', targetUserId)
        .single();
      if (targetErr || !target?.auth_uid) {
        return jsonResponse(404, { error: 'Không tìm thấy tài khoản Supabase Auth hợp lệ.' });
      }

      const { error: resetErr } = await adminClient.auth.admin.updateUserById(target.auth_uid, {
        password: newPassword,
      });
      if (resetErr) {
        return jsonResponse(400, { error: resetErr.message ?? 'Không thể đặt lại mật khẩu.' });
      }

      return jsonResponse(200, { updated: true });
    }

    return jsonResponse(400, { error: `Không hỗ trợ tác vụ "${action}".` });
  } catch (err) {
    return jsonResponse(500, {
      error: err instanceof Error ? err.message : 'Lỗi không xác định trên Edge Function.',
    });
  }
});
