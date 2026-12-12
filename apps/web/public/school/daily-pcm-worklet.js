// fork: the daily's microphone audio as 16 kHz 16-bit PCM, about every 100 ms (apps/web/src/school/daily/voice.ts).
// The audio goes from this tab to the Worker's relay and on to speech-to-text; nothing stores it.
class Pcm16Chunker extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(1600);
    this.length = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        const v = Math.max(-1, Math.min(1, channel[i]));
        this.buffer[this.length++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        if (this.length === this.buffer.length) {
          this.port.postMessage(this.buffer.buffer.slice(0));
          this.length = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("pcm16-chunker", Pcm16Chunker);
