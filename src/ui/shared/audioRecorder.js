/**
 * Tiện ích thu âm Micro trực tiếp trên trình duyệt cho phần thi Speaking (F1.4.3),
 * lưu thành Data URL base64 để phát lại bền vững ở trang chấm điểm F1.4.4.
 * Có fallback tạo bản ghi âm WAV mẫu (Web Audio) nếu máy không gắn micro khi chạy demo.
 */
export class BrowserAudioRecorder {
  #mediaRecorder = null;
  #stream = null;
  #chunks = [];

  get isRecording() {
    return this.#mediaRecorder?.state === 'recording';
  }

  async start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Trình duyệt không hỗ trợ WebRTC MediaRecorder API.');
    }
    this.#stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType =
      typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : undefined;
    this.#chunks = [];
    this.#mediaRecorder = new MediaRecorder(this.#stream, mimeType ? { mimeType } : undefined);
    this.#mediaRecorder.ondataavailable = (evt) => {
      if (evt.data && evt.data.size > 0) this.#chunks.push(evt.data);
    };
    this.#mediaRecorder.start(250);
  }

  stopAndGetBlob() {
    return new Promise((resolve, reject) => {
      if (!this.#mediaRecorder) {
        reject(new Error('Chưa bắt đầu phiên thu âm.'));
        return;
      }
      this.#mediaRecorder.onstop = () => {
        try {
          const cleanType = String(this.#mediaRecorder.mimeType || 'audio/webm').split(';')[0].trim() || 'audio/webm';
          const blob = new Blob(this.#chunks, { type: cleanType });
          this.#releaseStream();
          resolve(blob);
        } catch (err) {
          this.#releaseStream();
          reject(err);
        }
      };
      this.#mediaRecorder.stop();
    });
  }

  async stopAndEncodeBase64() {
    const blob = await this.stopAndGetBlob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Không đọc được dữ liệu âm thanh thu được.'));
      reader.readAsDataURL(blob);
    });
  }

  cancel() {
    if (this.#mediaRecorder && this.#mediaRecorder.state !== 'inactive') {
      this.#mediaRecorder.stop();
    }
    this.#releaseStream();
  }

  #releaseStream() {
    if (this.#stream) {
      this.#stream.getTracks().forEach((t) => t.stop());
      this.#stream = null;
    }
  }

  static #buildSynthesizedWavBuffer() {
    const sampleRate = 8000;
    const durationSec = 1.5;
    const numSamples = Math.floor(sampleRate * durationSec);
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);

    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i += 1) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);

    for (let i = 0; i < numSamples; i += 1) {
      const freq = i < numSamples / 2 ? 440 : 523.25;
      const amp = Math.sin((2 * Math.PI * freq * i) / sampleRate) * 0.25 * (1 - i / numSamples);
      view.setInt16(44 + i * 2, Math.floor(amp * 32767), true);
    }
    return buffer;
  }

  /** Tạo 1 tệp WAV 1.5 giây nhẹ (Blob) phòng trường hợp máy chạy thử không có Micro */
  static createSynthesizedDemoAudioBlob() {
    return new Blob([BrowserAudioRecorder.#buildSynthesizedWavBuffer()], { type: 'audio/wav' });
  }

  /** Tạo 1 tệp WAV 1.5 giây nhẹ (Data URL base64) cho chế độ Mock */
  static createSynthesizedDemoAudioUrl() {
    const bytes = new Uint8Array(BrowserAudioRecorder.#buildSynthesizedWavBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    return `data:audio/wav;base64,${btoa(binary)}`;
  }
}
