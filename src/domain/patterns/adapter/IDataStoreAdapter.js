import { AppError } from '../../errors/DomainErrors.js';

/**
 * GoF Adapter — Target Interface:
 * Chuẩn hóa hợp đồng chuyển đổi dữ liệu giữa nguồn thô bên ngoài (Supabase JSON / Local JSON / CSV...)
 * và Domain Entities của tầng nghiệp vụ.
 */
export class IDataStoreAdapter {
  adaptRowToDomain(_tableName, _rawRow) {
    throw new AppError('Adapter phải cài đặt adaptRowToDomain(tableName, rawRow).', 'NOT_IMPLEMENTED');
  }

  adaptEntityToRaw(_tableName, _entity) {
    throw new AppError('Adapter phải cài đặt adaptEntityToRaw(tableName, entity).', 'NOT_IMPLEMENTED');
  }

  adaptManyToDomain(tableName, rawRows = []) {
    return rawRows.map((row) => this.adaptRowToDomain(tableName, row));
  }
}
