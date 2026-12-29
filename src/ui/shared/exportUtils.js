import { ReportService } from '../../bll/ReportService.js';

export function downloadCsvFile(filename, headers, rows) {
  const csv = ReportService.formatCsvUtf8Bom(headers, rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 500);
}

export function triggerPrintPdfReport() {
  window.print();
}
