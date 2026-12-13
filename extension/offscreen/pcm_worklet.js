// AudioWorkletProcessor chạy trên luồng âm thanh thực của Chrome, gửi mẫu PCM float32 về offscreen.js.
// Thay thế hoàn toàn ScriptProcessorNode (đã bị Chrome đánh dấu deprecated).

class SubVideoPcmProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      // Sao chép buffer để tránh bị ghi đè khi chuyển qua MessagePort
      // A player may only send dialogue on the right or centre channel.
      const mono = new Float32Array(input[0].length);
      for (const channel of input) {
        for (let i = 0; i < mono.length; i++) mono[i] += channel[i] / input.length;
      }
      this.port.postMessage(mono, [mono.buffer]);
    }
    return true;
  }
}

registerProcessor("subvideo-pcm-processor", SubVideoPcmProcessor);
