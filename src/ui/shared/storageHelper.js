import { ValidationError } from '../../domain/errors/DomainErrors.js';

export const STORAGE_LIMITS = Object.freeze({
  MATERIALS_MAX_BYTES: 25 * 1024 * 1024,
  SUBMISSIONS_MAX_BYTES: 15 * 1024 * 1024,
});

export function sanitizeFileName(fileName) {
  const raw = String(fileName || 'file')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[_.-]+|[_.-]+$/g, '');
  return (raw || 'file').slice(0, 120);
}

export function buildMaterialStoragePath(classId, fileName, now = Date.now()) {
  if (!classId) throw new ValidationError('Thiếu mã lớp học để tạo đường dẫn lưu học liệu.');
  return `${classId}/${now}-${sanitizeFileName(fileName)}`;
}

export function buildSubmissionStoragePath(classId, studentUserId, fileName, now = Date.now()) {
  if (!classId || !studentUserId) {
    throw new ValidationError('Thiếu mã lớp hoặc mã học viên để tạo đường dẫn lưu bài nộp.');
  }
  return `${classId}/${studentUserId}/${now}-${sanitizeFileName(fileName)}`;
}

export function parseSupabaseStorageUrl(fileUrl) {
  if (typeof fileUrl !== 'string') return null;
  const m = fileUrl.trim().match(
    /^https?:\/\/[^/]+\/storage\/v1\/object\/(?:authenticated|public|sign)\/([^/]+)\/([^?#]+)/i
  );
  if (!m) return null;
  const bucket = decodeURIComponent(m[1]);
  const path = m[2]
    .split('/')
    .map((seg) => decodeURIComponent(seg))
    .join('/');
  return { bucket, path };
}

export function inferMaterialFileType(file) {
  const mime = String(file?.type || '').toLowerCase();
  const name = String(file?.name || '').toLowerCase();
  if (mime === 'application/pdf' || name.endsWith('.pdf')) return 'PDF';
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|webm)$/.test(name)) return 'AUDIO';
  if (mime.startsWith('video/') || /\.(mp4|webm)$/.test(name)) return 'VIDEO';
  return 'LINK';
}

export function isAudioFileUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  if (url.startsWith('data:audio/')) return true;
  const parsed = parseSupabaseStorageUrl(url);
  const candidate = parsed ? parsed.path : url;
  return /\.(mp3|wav|webm|ogg|m4a)(\?|#|$)/i.test(candidate);
}

export function validateUploadFile(file, { maxBytes, label = 'tệp' } = {}) {
  if (!file) throw new ValidationError(`Vui lòng chọn ${label} để tải lên.`);
  if (typeof maxBytes === 'number' && file.size > maxBytes) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    throw new ValidationError(`Dung lượng ${label} vượt quá giới hạn ${mb} MB.`);
  }
}

export async function resolveDisplayFileUrl(container, fileUrl, expiresInSec = 3600) {
  if (!fileUrl) return '';
  const parsed = parseSupabaseStorageUrl(fileUrl);
  if (parsed && container?.supabaseClient?.storageCreateSignedUrl) {
    return container.supabaseClient.storageCreateSignedUrl(parsed.bucket, parsed.path, expiresInSec);
  }
  return fileUrl;
}

export function getFileDisplayLabel(fileUrl) {
  if (!fileUrl) return '';
  const parsed = parseSupabaseStorageUrl(fileUrl);
  if (parsed) {
    const fileName = parsed.path.split('/').pop() || 'Tệp đính kèm';
    return fileName.replace(/^\d{10,}-/, '');
  }
  return fileUrl;
}

export async function openDisplayFileInNewTab(container, fileUrl, expiresInSec = 3600) {
  if (!fileUrl) throw new ValidationError('Chưa có tệp hoặc liên kết để mở.');
  const parsed = parseSupabaseStorageUrl(fileUrl);
  if (!parsed || !container?.supabaseClient?.storageCreateSignedUrl) {
    window.open(fileUrl, '_blank', 'noopener,noreferrer');
    return;
  }

  // Mở cửa sổ chờ đồng bộ trong sự kiện click để không bị trình duyệt chặn pop-up sau await.
  const popup = window.open('', '_blank');
  if (!popup) {
    const signedUrl = await resolveDisplayFileUrl(container, fileUrl, expiresInSec);
    throw new ValidationError(`Trình duyệt đang chặn cửa sổ mới. Vui lòng cho phép pop-up hoặc thử mở lại: ${signedUrl}`);
  }
  try {
    popup.opener = null;
    if (popup.document?.body) {
      popup.document.title = 'Đang mở tệp...';
      popup.document.body.innerHTML =
        '<p style="font-family:sans-serif;padding:24px;color:#0D1112">Đang tạo liên kết an toàn để mở tệp, vui lòng chờ...</p>';
    }
    const signedUrl = await resolveDisplayFileUrl(container, fileUrl, expiresInSec);
    popup.location.replace(signedUrl);
  } catch (err) {
    popup.close();
    throw err;
  }
}

function detectPreviewKind(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (clean.startsWith('data:audio/')) return 'audio';
  if (clean.startsWith('data:image/')) return 'image';
  const parsed = parseSupabaseStorageUrl(clean);
  const candidate = (parsed ? parsed.path : clean).split(/[?#]/)[0].toLowerCase();
  if (/\.(png|jpe?g|webp|gif|bmp)$/.test(candidate)) return 'image';
  if (/\.(mp3|wav|ogg|m4a|aac)$/.test(candidate)) return 'audio';
  if (/\.(mp4|webm|mov)$/.test(candidate)) return 'video';
  if (/\.pdf$/.test(candidate)) return 'pdf';
  return 'frame';
}

export async function toggleInlineFilePreview(
  container,
  {
    hostEl,
    fileUrl,
    buttonEl = null,
    openLabel = 'Xem trực tiếp',
    closeLabel = 'Ẩn tệp',
    allowExternalTabFallback = true,
    proctorNote = '',
  } = {}
) {
  if (!hostEl) return false;
  const currentUrl = hostEl.dataset.previewUrl || '';
  const isOpen = !hostEl.classList.contains('hidden');
  if (isOpen && currentUrl === fileUrl) {
    hostEl.replaceChildren();
    hostEl.classList.add('hidden');
    delete hostEl.dataset.previewUrl;
    if (buttonEl) buttonEl.textContent = openLabel;
    return false;
  }

  if (!fileUrl) throw new ValidationError('Chưa có tệp hoặc liên kết để xem.');
  const resolvedUrl = await resolveDisplayFileUrl(container, fileUrl);
  const kind = detectPreviewKind(fileUrl);

  hostEl.replaceChildren();
  const wrapper = document.createElement('div');
  wrapper.className = 'flex flex-col gap-2 pt-2';

  if (kind === 'image') {
    const img = document.createElement('img');
    img.src = resolvedUrl;
    img.alt = getFileDisplayLabel(fileUrl) || 'Hình ảnh đính kèm';
    img.className = 'inline-file-img';
    wrapper.appendChild(img);
  } else if (kind === 'audio') {
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.src = resolvedUrl;
    audio.className = 'w-full';
    wrapper.appendChild(audio);
  } else if (kind === 'video') {
    const video = document.createElement('video');
    video.controls = true;
    video.src = resolvedUrl;
    video.className = 'inline-file-video';
    wrapper.appendChild(video);
  } else {
    const iframe = document.createElement('iframe');
    iframe.src = resolvedUrl;
    iframe.title = getFileDisplayLabel(fileUrl) || 'Xem trực tiếp tệp đính kèm';
    iframe.className = 'inline-file-frame';
    wrapper.appendChild(iframe);
  }

  const footer = document.createElement('div');
  footer.className = 'flex flex-wrap items-center justify-between gap-2';
  const note = document.createElement('span');
  note.className = 'font-label text-[12px] text-light-on-surface-variant';
  note.textContent =
    proctorNote ||
    (kind === 'pdf' || kind === 'frame'
      ? 'Đang hiển thị trực tiếp ngay trong trang (không chuyển tab).'
      : `Đang phát/hiển thị: ${getFileDisplayLabel(fileUrl)}`);
  footer.appendChild(note);

  if (allowExternalTabFallback && (kind === 'pdf' || kind === 'frame')) {
    const fallbackLink = document.createElement('a');
    fallbackLink.href = resolvedUrl;
    fallbackLink.target = '_blank';
    fallbackLink.rel = 'noopener noreferrer';
    fallbackLink.className = 'font-label text-[12px] text-light-primary hover:underline';
    fallbackLink.textContent = 'Không hiển thị được? Mở tab mới';
    footer.appendChild(fallbackLink);
  }

  wrapper.appendChild(footer);
  hostEl.appendChild(wrapper);
  hostEl.dataset.previewUrl = fileUrl;
  hostEl.classList.remove('hidden');
  if (buttonEl) buttonEl.textContent = closeLabel;
  return true;
}

export function extensionForAudioMime(mimeType) {
  const clean = String(mimeType || '').split(';')[0].trim().toLowerCase();
  switch (clean) {
    case 'audio/wav':
      return 'wav';
    case 'audio/mpeg':
      return 'mp3';
    case 'audio/mp4':
      return 'm4a';
    case 'audio/ogg':
      return 'ogg';
    default:
      return 'webm';
  }
}
