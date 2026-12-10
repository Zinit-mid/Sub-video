// AudioWorkletProcessor chạy trên luồng âm thanh thực của Chrome, gửi mẫu PCM float32 về offscreen.js.
// Thay thế hoàn toàn ScriptProcessorNode (đã bị Chrome đánh dấu deprecated).

class SubVideoPcmProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      // Sao chép buffer để tránh bị ghi đè khi chuyển qua MessagePort
      this.port.postMessage(new Float32Array(input[0]));
    }
    return true;
  }
}

registerProcessor("subvideo-pcm-processor", SubVideoPcmProcessor);
