# Local voice server. Loads the XTTS model once, prepares the voice from voice/sample.wav once,
# then turns text into speech. Listens on 127.0.0.1 only and runs on this PC.
# Start it with: .venv-voice\Scripts\python voice\speak_server.py
import io
import json
import os
import time
import wave
from http.server import BaseHTTPRequestHandler, HTTPServer

os.environ.setdefault("COQUI_TOS_AGREED", "1")  # accepts the model's licence terms for personal use

import numpy as np  # noqa: E402
import torch  # noqa: E402
from TTS.api import TTS  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
SAMPLE = os.path.join(HERE, "sample.wav")
PORT = 7879
MAX_CHARS = 1000
RATE = 24000  # XTTS output sample rate
# Speaking pace: 1.0 is the model's normal pace, higher is faster. A request can pass its own "speed".
DEFAULT_SPEED = float(os.environ.get("ULTRON_VOICE_SPEED", "1.2"))

if not os.path.exists(SAMPLE):
    raise SystemExit(f"Voice sample not found: {SAMPLE}")

device = "cuda" if torch.cuda.is_available() else "cpu"
print(f"Loading voice model on {device} (first run downloads about 2 GB)...", flush=True)
model = TTS("tts_models/multilingual/multi-dataset/xtts_v2").to(device).synthesizer.tts_model

# Reading the sample is slow, so do it once here instead of on every reply.
started = time.time()
with torch.inference_mode():
    gpt_cond_latent, speaker_embedding = model.get_conditioning_latents(audio_path=[SAMPLE])
print(f"Voice prepared from sample.wav in {time.time() - started:.1f}s", flush=True)
print(f"Voice server ready on http://127.0.0.1:{PORT}", flush=True)


def to_wav_bytes(samples):
    pcm = (np.clip(np.asarray(samples, dtype=np.float32), -1.0, 1.0) * 32767).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("content-length", 0))
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except json.JSONDecodeError:
            return self._reply(400, b"bad json", "text/plain")
        text = str(body.get("text", "")).strip()[:MAX_CHARS]
        if not text:
            return self._reply(400, b"no text", "text/plain")

        try:
            speed = float(body.get("speed", DEFAULT_SPEED))
        except (TypeError, ValueError):
            speed = DEFAULT_SPEED
        speed = min(1.8, max(0.7, speed))

        started = time.time()
        with torch.inference_mode():
            out = model.inference(text, "en", gpt_cond_latent, speaker_embedding, speed=speed)
        wav = out["wav"]
        if torch.is_tensor(wav):
            wav = wav.cpu().numpy()
        data = to_wav_bytes(wav)
        print(f"{len(text):4d} chars at speed {speed:.2f} -> {len(wav) / RATE:.1f}s of speech in {time.time() - started:.1f}s", flush=True)
        self._reply(200, data, "audio/wav")

    def _reply(self, status, data, kind):
        self.send_response(status)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass  # keep the console quiet; errors still show as tracebacks


HTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
