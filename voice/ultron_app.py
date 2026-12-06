# Ultron as a Windows app: one icon, no terminal windows.
# Starts the chat server and the voice server hidden, runs the hotkey assistant, and shows a
# tray icon (next to the clock) to talk, open the chat page, see logs, or quit.
# Run with pythonw.exe so no console appears: .venv-voice\Scripts\pythonw.exe voice\ultron_app.py
import ctypes
import os
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
LOGS = os.path.join(ROOT, "logs")
os.makedirs(LOGS, exist_ok=True)

# pythonw has no console, so print() would fail. Send all output to a log file instead.
_log = open(os.path.join(LOGS, "assistant.log"), "a", buffering=1, encoding="utf-8")
sys.stdout = sys.stderr = _log
print(f"\n--- Ultron starting {time.ctime()} ---")

# Only one copy may run; a second one would fight over the hotkey and the microphone.
_mutex = ctypes.windll.kernel32.CreateMutexW(None, False, "Local\\UltronSafeApp")
if ctypes.windll.kernel32.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
    ctypes.windll.user32.MessageBoxW(None, "Ultron is already running. Look for its icon next to the clock.", "Ultron", 0x40)
    sys.exit(0)

import pystray  # noqa: E402

sys.path.insert(0, HERE)
from icon import make_icon  # noqa: E402

CHAT_PORT = os.environ.get("ULTRON_PORT", "7878")
NO_WINDOW = 0x08000000
children = []


def is_up(url):
    try:
        urllib.request.urlopen(url, timeout=2)
        return True
    except urllib.error.HTTPError:
        return True  # it answered, even if with an error code
    except Exception:
        return False


def start_hidden(name, args, ready_url, wait=180):
    """Starts a server without a window, unless one is already running, and waits until it answers."""
    if is_up(ready_url):
        print(f"{name}: already running")
        return True
    log = open(os.path.join(LOGS, f"{name}.log"), "a", buffering=1, encoding="utf-8")
    try:
        children.append(subprocess.Popen(args, cwd=ROOT, stdout=log, stderr=log, creationflags=NO_WINDOW))
    except OSError as err:
        print(f"{name}: could not start {args[0]} ({err})")
        return False
    for _ in range(wait):
        if is_up(ready_url):
            print(f"{name}: ready")
            return True
        if children[-1].poll() is not None:
            print(f"{name}: exited with code {children[-1].returncode}; see logs\\{name}.log")
            return False
        time.sleep(1)
    print(f"{name}: did not start within {wait}s")
    return False


def start_everything(icon):
    icon.title = "Ultron: starting..."
    if not is_up("http://127.0.0.1:11434/"):
        start_hidden("ollama", ["ollama", "serve"], "http://127.0.0.1:11434/", wait=30)
    chat_ok = start_hidden("chat", ["node", os.path.join("src", "server.js")], f"http://127.0.0.1:{CHAT_PORT}/")
    # The voice server only answers POST; any HTTP answer (even an error) means it is up.
    start_hidden("voice", [sys.executable.replace("pythonw.exe", "python.exe"), os.path.join("voice", "speak_server.py")],
                 "http://127.0.0.1:7879/", wait=300)
    if not chat_ok:
        icon.notify("The chat server didn't start. Open logs from the tray menu.", "Ultron")

    import assistant
    globals()["assistant"] = assistant
    icon.title = f"Ultron: press Ctrl+Alt+{assistant.HOTKEY} to talk"
    icon.notify(f"Ready. Press Ctrl+Alt+{assistant.HOTKEY} in any window and speak.", "Ultron")
    try:
        assistant.main()
    except SystemExit as err:
        icon.notify(str(err), "Ultron")
        print("assistant stopped:", err)


def talk(icon, item):
    if "assistant" in globals():
        assistant.presses.put("hotkey")


def open_chat(icon, item):
    webbrowser.open(f"http://127.0.0.1:{CHAT_PORT}/")


def open_logs(icon, item):
    os.startfile(LOGS)


def quit_app(icon, item):
    if "assistant" in globals():
        assistant.stop.set()
    for p in children:
        p.terminate()
    icon.stop()


def main():
    icon = pystray.Icon(
        "ultron",
        make_icon(),
        "Ultron",
        menu=pystray.Menu(
            pystray.MenuItem("Talk", talk, default=True),  # also on a left-click of the icon
            pystray.MenuItem("Open chat page", open_chat),
            pystray.MenuItem("Show logs", open_logs),
            pystray.MenuItem("Quit Ultron", quit_app),
        ),
    )
    icon.run(setup=lambda i: (setattr(i, "visible", True), threading.Thread(target=start_everything, args=(i,), daemon=True).start()))


if __name__ == "__main__":
    main()
