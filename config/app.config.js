function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const value of Object.values(obj)) {
      deepFreeze(value);
    }
  }
  return obj;
}

/**
 * Cấu hình đang chạy thực tế: đã kết nối trực tiếp Supabase lexisLMS SA (Auth + PostgREST + 6 RPC + Storage + Edge Function manage-users).
 * Chế độ 'mock' vẫn được giữ nguyên để chạy bộ kiểm thử độc lập và dự phòng cục bộ.
 */
export const APP_CONFIG = deepFreeze({
  appName: 'LexisEdu LMS',
  dataSourceMode: 'supabase',
  supabase: {
    url: 'https://hokvcdpcbkkvuqkknfjb.supabase.co',
    anonKey: 'sb_publishable_jLIlppgfWNqt8LZSLIsSOA_B87gIXyO',
    authProviderMode: 'supabase',
    syntheticEmail: {
      prefix: 'lexisedu',
      domain: 'noreply.internal',
    },
  },
  session: {
    timeoutMinutes: 120,
    storageKey: 'lexisedu_lms_session_v2',
    mockDbStorageKey: 'lexisedu_lms_mock_db_v2',
  },
  exam: {
    defaultMaxViolations: 3,
    autoSaveIntervalSec: 15,
  },
  reporting: {
    timelyGradingDays: 5,
    paceTolerancePercent: 15,
    inactiveWarningDays: 7,
  },
});
