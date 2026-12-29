/**
 * Cây CustomException chuẩn — không nuốt lỗi, không lộ stack trace ra UI.
 */
export class AppError extends Error {
  constructor(message, code = 'APP_ERROR', details = null) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(message, field = null) {
    super(message, 'VALIDATION_ERROR', field ? { field } : null);
    this.field = field;
  }
}

export class AuthorizationError extends AppError {
  constructor(message = 'Bạn không có quyền thực hiện thao tác này.') {
    super(message, 'AUTHORIZATION_ERROR');
  }
}

export class BusinessRuleError extends AppError {
  constructor(message, ruleCode = 'BUSINESS_RULE_VIOLATION') {
    super(message, ruleCode);
  }
}

export class NotFoundError extends AppError {
  constructor(entityName, id) {
    super(`Không tìm thấy ${entityName} với mã ${id}.`, 'NOT_FOUND', { entityName, id });
  }
}

export class DataModeViolationError extends AppError {
  constructor(tableCode, action) {
    super(
      `Thao tác "${action}" bị cấm theo chế độ dữ liệu của bảng ${tableCode}.`,
      'DATA_MODE_VIOLATION',
      { tableCode, action }
    );
  }
}
