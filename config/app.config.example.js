/**
 * Cấu hình mẫu ngoài — Sao chép thành app.config.js và điền thông tin Supabase khi chuyển từ Mock sang Cloud.
 * Không hard-code secret hoặc service_role key ở frontend.
 */
export const APP_CONFIG = {
  appName: 'LexisEdu LMS',
  dataSourceMode: 'mock', // 'mock' | 'supabase'
  supabase: {
    url: 'https://YOUR_PROJECT_ID.supabase.co',
    anonKey: 'YOUR_SUPABASE_ANON_KEY',
    authProviderMode: 'mock', // 'mock' | 'supabase_auth'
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
};
