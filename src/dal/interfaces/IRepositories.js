import { AppError } from '../../domain/errors/DomainErrors.js';

/** Interface chung gọn nhẹ tuân thủ ISP — mọi phương thức trả Promise (async-ready cho Supabase PostgREST/RPC) */
export class IReadRepository {
  async findAll() { throw new AppError('Chưa cài đặt findAll().', 'NOT_IMPLEMENTED'); }
  async findById(_id) { throw new AppError('Chưa cài đặt findById().', 'NOT_IMPLEMENTED'); }
}

/** Bảng CRU – Không xóa (T01–T04, T07, T09, T11, T13) */
export class ICruRepository extends IReadRepository {
  async insert(_entity) { throw new AppError('Chưa cài đặt insert().', 'NOT_IMPLEMENTED'); }
  async update(_entity) { throw new AppError('Chưa cài đặt update().', 'NOT_IMPLEMENTED'); }
}

/** Bảng CR – Chỉ ghi thêm (T10, T12) */
export class IAppendOnlyRepository extends IReadRepository {
  async append(_entity) { throw new AppError('Chưa cài đặt append().', 'NOT_IMPLEMENTED'); }
}

/** Bảng CRUD (T05, T06, T08, T14) */
export class ICrudRepository extends ICruRepository {
  async deleteById(_id) { throw new AppError('Chưa cài đặt deleteById().', 'NOT_IMPLEMENTED'); }
}

/** Hợp đồng giao dịch bất đồng bộ có Rollback (Mock savepoint / Supabase RPC) */
export class IUnitOfWork {
  async runInTransaction(_workFn) { throw new AppError('Chưa cài đặt runInTransaction().', 'NOT_IMPLEMENTED'); }
}
