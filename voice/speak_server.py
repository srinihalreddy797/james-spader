# Local voice server. Loads the XTTS model once, then turns text into speech in the
# voice of voice/sample.wav. Listens on 127.0.0.1 only and runs on this PC.
# Start it with: .venv-voice\Scripts\python voice\speak_server.py
import json
import os
import tempfile
from http.server import BaseHTTPRequestHandler, HTTPServer

os.environ.setdefault("COQUI_TOS_AGREED", "1")  # accepts the model's licence terms for personal use

from TTS.api import TTS  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
SAMPLE = os.path.join(HERE, "sample.wav")
PORT = 7879
MAX_CHARS = 1000

print("Loading voice model (first run downloads about 2 GB)...", flush=True)
tts = TTS("tts_models/multilingual/multi-dataset/xtts_v2", gpu=True)
print(f"Voice server ready on http://127.0.0.1:{PORT}", flush=True)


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

        fd, out = tempfile.mkstemp(suffix=".wav")
        os.close(fd)
        try:
            tts.tts_to_file(text=text, speaker_wav=SAMPLE, language="en", file_path=out)
            with open(out, "rb") as f:
                data = f.read()
        finally:
            os.remove(out)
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
