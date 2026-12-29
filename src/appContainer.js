import { APP_CONFIG } from '../config/app.config.js';
import { MockDataStore, MockUnitOfWork } from './dal/mock/MockUnitOfWork.js';
import { createRepositoryRegistry } from './dal/repositories/LmsRepositories.js';
import { SupabaseClient } from './dal/supabase/SupabaseClient.js';
import {
  SupabaseRpcMapper,
  SupabaseUnitOfWork,
  createSupabaseRepositoryRegistry,
} from './dal/supabase/SupabaseRepositories.js';
import { SupabaseJsonAdapter } from './domain/patterns/adapter/SupabaseJsonAdapter.js';
import { LmsEventBus } from './domain/patterns/observer/LmsEventBus.js';
import { NotificationObserver } from './domain/patterns/observer/NotificationObserver.js';
import { AuthService } from './bll/AuthService.js';
import { SupabaseAuthService } from './bll/SupabaseAuthService.js';
import { UserService } from './bll/UserService.js';
import { AcademicService } from './bll/AcademicService.js';
import { NotificationService } from './bll/NotificationService.js';
import { LearningService } from './bll/LearningService.js';
import { AssessmentService } from './bll/AssessmentService.js';
import { CertificateService } from './bll/CertificateService.js';
import { ReportService } from './bll/ReportService.js';
import { AppError } from './domain/errors/DomainErrors.js';

/**
 * Composition Root duy nhất: Lắp ráp DAL (async-ready) + Adapter + Observer + UnitOfWork + BLL Services qua Constructor Injection.
 * Hợp đồng DAL/UnitOfWork/EventBus/BLL đều dùng async/await để chuyển từ Mock sang Supabase (PostgREST/Auth/RPC) tại đây mà không phải refactor lại BLL hay Domain.
 */
export function createAppContainer(options) {
  const {
    storage = null,
    initialData = null,
    clock = () => new Date(),
    dataSourceMode = APP_CONFIG.dataSourceMode,
    supabaseConfig = APP_CONFIG.supabase,
    fetchImpl = null,
    accessToken = null,
    refreshToken = null,
    onSessionRefreshed = null,
    onSessionExpired = null,
  } = options ?? {};

  if (dataSourceMode !== 'mock' && dataSourceMode !== 'supabase') {
    throw new AppError(
      `Chế độ nguồn dữ liệu "${dataSourceMode}" chưa được hỗ trợ (chỉ hỗ trợ "mock" hoặc "supabase").`,
      'UNSUPPORTED_DATA_SOURCE_MODE',
      { dataSourceMode }
    );
  }

  const adapter = new SupabaseJsonAdapter();
  let dataStore = null;
  let supabaseClient = null;
  let rpc = null;
  let repos;
  let unitOfWork;
  let authService;

  if (dataSourceMode === 'supabase') {
    supabaseClient = new SupabaseClient({
      url: supabaseConfig?.url,
      anonKey: supabaseConfig?.anonKey,
      fetchImpl,
      accessToken,
      refreshToken,
      onSessionRefreshed,
      onSessionExpired,
    });
    repos = createSupabaseRepositoryRegistry(supabaseClient, adapter);
    unitOfWork = new SupabaseUnitOfWork();
    rpc = new SupabaseRpcMapper(supabaseClient, adapter);
    authService = new SupabaseAuthService({
      client: supabaseClient,
      adapter,
      clock,
      emailConfig: supabaseConfig?.syntheticEmail,
    });
  } else {
    dataStore = new MockDataStore({
      storageKey: APP_CONFIG.session.mockDbStorageKey,
      storage,
      initialData,
    });
    repos = createRepositoryRegistry(dataStore, adapter);
    unitOfWork = new MockUnitOfWork(dataStore);
    authService = new AuthService({
      userRepo: repos.users,
      clock,
      emailConfig: APP_CONFIG.supabase?.syntheticEmail,
    });
  }

  const eventBus = new LmsEventBus();
  const notificationObserver = new NotificationObserver(repos.notifications);
  eventBus.attach(notificationObserver);
  const userService = new UserService({
    userRepo: repos.users,
    edgeClient: supabaseClient,
    adapter,
    emailConfig: APP_CONFIG.supabase?.syntheticEmail,
  });
  const academicService = new AcademicService({
    courseRepo: repos.courses,
    classRepo: repos.classes,
    enrollmentRepo: repos.enrollments,
    userRepo: repos.users,
    unitOfWork,
    eventBus,
    rpc,
  });
  const notificationService = new NotificationService({
    notificationRepo: repos.notifications,
    enrollmentRepo: repos.enrollments,
    classRepo: repos.classes,
    userRepo: repos.users,
    eventBus,
  });
  const learningService = new LearningService({
    lessonRepo: repos.lessons,
    materialRepo: repos.materials,
    progressRepo: repos.lessonProgress,
    classRepo: repos.classes,
    enrollmentRepo: repos.enrollments,
    userRepo: repos.users,
    unitOfWork,
    rpc,
    paceTolerancePercent: APP_CONFIG.reporting?.paceTolerancePercent ?? 15,
    inactiveWarningDays: APP_CONFIG.reporting?.inactiveWarningDays ?? 7,
    clock,
  });
  const assessmentService = new AssessmentService({
    assessmentRepo: repos.assessments,
    submissionRepo: repos.submissions,
    violationRepo: repos.examViolationLogs,
    resultRepo: repos.assessmentResults,
    discussionRepo: repos.resultDiscussions,
    classRepo: repos.classes,
    enrollmentRepo: repos.enrollments,
    userRepo: repos.users,
    unitOfWork,
    eventBus,
    rpc,
    defaultMaxViolations: APP_CONFIG.exam?.defaultMaxViolations ?? 3,
    clock,
  });
  const certificateService = new CertificateService({
    certificateRepo: repos.certificates,
    enrollmentRepo: repos.enrollments,
    classRepo: repos.classes,
    courseRepo: repos.courses,
    lessonRepo: repos.lessons,
    progressRepo: repos.lessonProgress,
    assessmentRepo: repos.assessments,
    submissionRepo: repos.submissions,
    resultRepo: repos.assessmentResults,
    userRepo: repos.users,
    unitOfWork,
    eventBus,
    rpc,
    clock,
  });
  const reportService = new ReportService({
    userRepo: repos.users,
    courseRepo: repos.courses,
    classRepo: repos.classes,
    enrollmentRepo: repos.enrollments,
    lessonRepo: repos.lessons,
    materialRepo: repos.materials,
    progressRepo: repos.lessonProgress,
    assessmentRepo: repos.assessments,
    submissionRepo: repos.submissions,
    resultRepo: repos.assessmentResults,
    discussionRepo: repos.resultDiscussions,
    certificateRepo: repos.certificates,
    timelyGradingDays: APP_CONFIG.reporting?.timelyGradingDays ?? 5,
    clock,
  });

  return {
    config: APP_CONFIG,
    dataSourceMode,
    dataStore,
    supabaseClient,
    rpc,
    adapter,
    repos,
    unitOfWork,
    eventBus,
    services: {
      authService,
      userService,
      academicService,
      notificationService,
      learningService,
      assessmentService,
      certificateService,
      reportService,
    },
  };
}
