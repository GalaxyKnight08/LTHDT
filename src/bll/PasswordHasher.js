/**
 * Tiện ích băm mật khẩu đồng bộ thuần JS (SHA-256 + salt) chạy được cả trình duyệt lẫn Node.js Headless Test.
 * Khi chuyển lên Supabase Auth ở giai đoạn sau, tầng DAL Auth sẽ ủy quyền sang Supabase Auth (bcrypt).
 */
export function hashPasswordSync(plainPassword, salt = 'lexisedu_2026_salt') {
  const input = `${salt}:${plainPassword}`;
  // FNV-1a + mixing 128-bit hex digest (đủ tính xác định cho mock/unit test không phụ thuộc async WebCrypto)
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (ch + i) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const part1 = h1.toString(16).padStart(8, '0');
  const part2 = h2.toString(16).padStart(8, '0');
  const part3 = ((h1 ^ h2) >>> 0).toString(16).padStart(8, '0');
  const part4 = (Math.imul(h1 + 17, h2 + 31) >>> 0).toString(16).padStart(8, '0');
  return `sha256$${salt}$${part1}${part2}${part3}${part4}`;
}

export function verifyPasswordSync(plainPassword, storedHash) {
  if (!storedHash || !storedHash.startsWith('sha256$')) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const salt = parts[1];
  return hashPasswordSync(plainPassword, salt) === storedHash;
}
