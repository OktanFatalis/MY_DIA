"""Распознавание речи Whisper для MY_DIA (faster-whisper): POST /transcribe с WAV, ответ {"text", "words"}.
Только 127.0.0.1. По умолчанию на процессоре, чтобы не занимать видеопамять чат-модели."""
import io, json, os, sys, threading, wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy
from faster_whisper import WhisperModel

model_dir, port = sys.argv[1], int(sys.argv[2])
device = os.environ.get("WHISPER_DEVICE", "cpu")
model = WhisperModel(model_dir, device=device, compute_type=os.environ.get("WHISPER_COMPUTE", "int8"), local_files_only=True)
language = os.environ.get("WHISPER_LANGUAGE") or None
lock = threading.Lock()


def samples(data):
    """Нода присылает WAV 16 кГц моно 16 бит — читаем сами, без внешних декодеров."""
    with wave.open(io.BytesIO(data)) as f:
        if (f.getframerate(), f.getnchannels(), f.getsampwidth()) != (16000, 1, 2):
            raise ValueError("нужен WAV 16 кГц, моно, 16 бит")
        return numpy.frombuffer(f.readframes(f.getnframes()), dtype=numpy.int16).astype(numpy.float32) / 32768


def transcribe(data, asked=None):
    segments, _ = model.transcribe(samples(data), language=asked or language, word_timestamps=True, vad_filter=True, condition_on_previous_text=False)
    segments = list(segments)
    words = [{"w": w.word.strip(), "s": round(w.start, 2), "e": round(w.end, 2)} for s in segments for w in (s.words or [])]
    return {"text": "".join(s.text for s in segments).strip(), "words": words}


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, body):
        data = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.reply(200, {"status": "ok"})

    def do_POST(self):
        # Свой тип содержимого не даёт чужой веб-странице обратиться сюда без разрешения CORS.
        if self.path != "/transcribe" or self.headers.get("content-type") != "audio/wav":
            return self.reply(404, {"error": "not found"})
        size = int(self.headers.get("content-length", 0))
        if not 44 < size < 2_000_000:
            return self.reply(400, {"error": "bad size"})
        data = self.rfile.read(size)
        try:
            with lock:
                answer = transcribe(data, self.headers.get("x-language") or None)
        except Exception as e:  # ошибку отдаём клиенту, сервер живёт дальше
            return self.reply(500, {"error": str(e)})
        self.reply(200, answer)

    def log_message(self, *args):
        pass


print("ready", flush=True)
ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
