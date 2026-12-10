# Background voice assistant for Windows. Works while you are busy in any other window:
#   1. Press Ctrl+Alt+7 (or the key in ULTRON_HOTKEY), hear a beep, and say what you want.
#   2. It sends that to the chat server (npm start) and speaks the reply.
#   3. When an action needs approval, it reads the action aloud. Say "approve" or "deny".
#      Anything else, or silence, counts as deny.
# Speech recognition runs on this PC (faster-whisper); nothing is sent to the internet.
# Start it with: .venv-voice\Scripts\python voice\assistant.py
import ctypes
import ctypes.wintypes as wt
import io
import json
import os
import queue
import subprocess
import threading
import time
import urllib.error
import urllib.request
import uuid
import wave
import winsound
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import sounddevice as sd
from faster_whisper import WhisperModel

from decide import parse_decision, sentences, speakable

CHAT = "http://127.0.0.1:" + os.environ.get("ULTRON_PORT", "7878")
VOICE = "http://127.0.0.1:7879/"
RATE = 16000
SESSION = "voice-" + uuid.uuid4().hex[:8]
STT_MODEL = os.environ.get("ULTRON_STT_MODEL", "base.en")
# The key pressed together with Ctrl+Alt: a letter or digit, e.g. ULTRON_HOTKEY=U for Ctrl+Alt+U.
HOTKEY = os.environ.get("ULTRON_HOTKEY", "7").strip().upper()[:1] or "7"
if not HOTKEY.isalnum():
    raise SystemExit("ULTRON_HOTKEY must be a single letter or digit")


# ---------- HTTP to the local servers ----------

def http(method, url, body=None, timeout=200):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"content-type": "application/json"} if data else {}
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except (urllib.error.URLError, TimeoutError, ConnectionError):
        return 0, b""


# ---------- Speaking ----------

SPEED = float(os.environ.get("ULTRON_VOICE_SPEED", "1.2"))


def voice_wav(text):
    status, data = http("POST", VOICE, {"text": text, "speed": SPEED}, timeout=120)
    return data if status == 200 else None


def play_wav(data):
    with wave.open(io.BytesIO(data)) as w:
        rate = w.getframerate()
        pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
    sd.play(pcm, rate)
    sd.wait()


def windows_voice(text):
    # Fallback when the voice server isn't running: the built-in Windows voice.
    # The text goes in an environment variable, never into the script itself.
    script = ("Add-Type -AssemblyName System.Speech; "
              "(New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak($env:ULTRON_SAY)")
    subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
                   env={**os.environ, "ULTRON_SAY": text}, creationflags=0x08000000)


fetcher = ThreadPoolExecutor(max_workers=1)


def speak(text):
    print("ULTRON:", text, flush=True)
    parts = sentences(text)
    nxt = fetcher.submit(voice_wav, parts[0])
    for i in range(len(parts)):
        data = nxt.result()
        if data is None:
            windows_voice(" ".join(parts[i:]))
            return
        nxt = fetcher.submit(voice_wav, parts[i + 1]) if i + 1 < len(parts) else None
        play_wav(data)


# ---------- Listening ----------

def beep(start=True):
    winsound.Beep(880 if start else 520, 120)


def record(max_wait=6.0, max_len=12.0, tail=1.0):
    """Records until you stop talking. Returns None if nobody spoke within max_wait seconds."""
    step = 0.1
    chunk = int(RATE * step)
    frames, started, silent, total = [], False, 0.0, 0.0
    with sd.InputStream(samplerate=RATE, channels=1, dtype="float32") as stream:
        noise = [float(np.sqrt(np.mean(stream.read(chunk)[0] ** 2))) for _ in range(3)]
        threshold = max(0.01, 3 * float(np.mean(noise)))
        while True:
            data, _ = stream.read(chunk)
            level = float(np.sqrt(np.mean(data ** 2)))
            total += step
            loud = level > threshold
            if loud:
                started, silent = True, 0.0
            if started:
                frames.append(data.copy())
                if not loud:
                    silent += step
                if silent >= tail or total >= max_len:
                    break
            elif total >= max_wait:
                return None
    return np.concatenate(frames)[:, 0]


def transcribe(audio):
    if audio is None:
        return ""
    segments, _ = stt.transcribe(audio, language="en", beam_size=1)
    return " ".join(s.text.strip() for s in segments).strip()


def listen(**kw):
    beep(True)
    audio = record(**kw)
    beep(False)
    text = transcribe(audio)
    if text:
        print("You:", text, flush=True)
    return text


# ---------- Talking to the assistant ----------

cursor = 0


def ask_approval(event):
    action = speakable(event.get("description", event.get("tool", "do something")))
    decision = None
    for attempt in range(2):
        speak(f"I want to {action}. Say approve or deny.")
        decision = parse_decision(listen(max_wait=6.0))
        if decision:
            break
        if attempt == 0:
            speak("Sorry, I didn't catch that.")
    allow = decision == "approve"
    http("POST", CHAT + "/api/approve", {"session": SESSION, "id": event["id"], "allow": allow})
    speak("Approved." if allow else "Okay, I won't do that.")


def follow_events():
    """Speaks replies and handles approvals until the assistant is done with this request."""
    global cursor
    while True:
        status, body = http("GET", f"{CHAT}/api/events?session={SESSION}&from={cursor}")
        if status != 200:
            speak("I lost the connection to the assistant.")
            return
        data = json.loads(body)
        cursor = data["next"]
        for ev in data["events"]:
            kind = ev.get("type")
            if kind == "say":
                speak(ev["text"])
            elif kind == "approval":
                ask_approval(ev)
            elif kind in ("result", "denied", "error"):
                print(f"[{kind}]", ev.get("text") or ev.get("tool") or "", flush=True)
            elif kind == "idle":
                return
        time.sleep(0.4)


def handle_command():
    text = listen(max_wait=6.0)
    if not text:
        speak("I didn't hear anything.")
        return
    status, body = http("POST", CHAT + "/api/chat", {"text": text, "session": SESSION})
    if status == 409:
        speak("I'm still working on the last request.")
    elif status != 200:
        speak("The assistant isn't running. Start it with npm start.")
    else:
        follow_events()


# ---------- Global hotkey ----------

def hotkey_loop(events):
    user32 = ctypes.windll.user32
    mod_alt, mod_control, mod_norepeat, wm_hotkey = 0x1, 0x2, 0x4000, 0x0312
    vk = ord(HOTKEY)  # virtual-key codes for A-Z and 0-9 equal their ASCII codes
    if not user32.RegisterHotKey(None, 1, mod_alt | mod_control | mod_norepeat, vk):
        events.put("taken")
        return
    msg = wt.MSG()
    while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) != 0:
        if msg.message == wm_hotkey:
            events.put("hotkey")


# Shared with the tray app: it puts "hotkey" here for its Talk menu item and sets stop to quit.
presses = queue.Queue()
stop = threading.Event()

# New messages and reminders from the chat server, to be said between commands.
announcements = queue.Queue()
ANNOUNCE = os.environ.get("ULTRON_ANNOUNCE", "on") != "off"


def announcement_loop():
    """Polls /api/announcements and queues new items. Starts from 'now', so nothing old is replayed."""
    start = None
    while not stop.is_set():
        url = f"{CHAT}/api/announcements" + ("" if start is None else f"?from={start}")
        status, body = http("GET", url, timeout=10)
        if status == 200:
            data = json.loads(body)
            if start is not None:
                for item in data["items"]:
                    announcements.put(item)
            start = data["next"]
        time.sleep(3)


def say_announcements():
    while not announcements.empty():
        item = announcements.get_nowait()
        if item.get("kind") == "reminder":
            beep(True)
        speak(item["text"])


def main():
    global stt
    print(f"Loading speech recognition ({STT_MODEL})...", flush=True)
    stt = WhisperModel(STT_MODEL, device="cpu", compute_type="int8")

    if http("GET", f"{CHAT}/api/events?session=none")[0] == 0:
        print("Warning: the chat server isn't running yet. Start it with npm start.", flush=True)

    threading.Thread(target=hotkey_loop, args=(presses,), daemon=True).start()
    time.sleep(0.3)
    if not presses.empty() and presses.get() == "taken":
        raise SystemExit(f"Ctrl+Alt+{HOTKEY} is already used by another app. Set ULTRON_HOTKEY to another key.")

    if ANNOUNCE:
        threading.Thread(target=announcement_loop, daemon=True).start()

    print(f"Ready. Press Ctrl+Alt+{HOTKEY} in any window and speak. Ctrl+C here to quit.", flush=True)
    speak("Ready.")
    while not stop.is_set():
        try:
            # A timeout keeps Ctrl+C working; a plain blocking get() ignores it on Windows.
            if presses.get(timeout=0.5) != "hotkey":
                continue
        except queue.Empty:
            # Between commands is the only time announcements are spoken: never while listening.
            try:
                say_announcements()
            except Exception as err:
                print("Announcement error:", err, flush=True)
            continue
        try:
            handle_command()
        except Exception as err:  # keep running after one bad request
            print("Error:", err, flush=True)
            speak("Something went wrong with that request.")
        while not presses.empty():  # ignore presses made while it was busy
            presses.get_nowait()


if __name__ == "__main__":
    main()
