"""Run the shared canteen menu on a classroom LAN. Python 3.8+."""
import argparse
import json
import mimetypes
import re
import socket
import sqlite3
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent
DOCS = ROOT.parent / "docs"
MAX_BYTES = 24 * 1024 * 1024


def valid_menu(menu):
    if not isinstance(menu, dict):
        return False
    stalls, dishes = menu.get("stalls"), menu.get("dishes")
    if not isinstance(stalls, list) or not stalls or not isinstance(dishes, list):
        return False

    def named(row):
        return isinstance(row, dict) and isinstance(row.get("name"), str) and bool(row["name"].strip())

    def valid_image(value):
        return isinstance(value, str) and (not value or re.fullmatch(
            r"assets/[\w.-]+\.(?:png|jpg|jpeg|webp)|data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}", value))

    for stall in stalls:
        if not named(stall) or not valid_image(stall.get("img", "")) or type(stall.get("active", True)) is not bool:
            return False
    ids = set()
    for dish in dishes:
        if not named(dish) or type(dish.get("id")) is not int or dish["id"] < 1 or dish["id"] in ids:
            return False
        ids.add(dish["id"])
        if type(dish.get("stall")) is not int or not 0 <= dish["stall"] < len(stalls):
            return False
        if not valid_image(dish.get("img", "")) or not isinstance(dish.get("portion"), str):
            return False
        for key in ("price", "kcal", "protein", "carb", "fat"):
            v = dish.get(key)
            if type(v) not in (float, int) or not 0 <= v < 1e9:
                return False
        for key in ("ingredients", "tastes"):
            if not isinstance(dish.get(key), list) or not all(isinstance(x, str) for x in dish[key]):
                return False
        if not all(type(dish.get(key)) is bool for key in ("available", "verified")):
            return False
    return True


class MenuHandler(BaseHTTPRequestHandler):
    def reply(self, status, data, mime="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def local_admin(self):
        return (self.client_address[0] == "127.0.0.1" and
                self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}")

    def do_GET(self):
        path = unquote(urlsplit(self.path).path)
        if path == "/api/menu":
            with closing(sqlite3.connect(self.server.db)) as db:
                version, data = db.execute("SELECT version, data FROM menu WHERE id=1").fetchone()
            menu = json.loads(data)
            menu.update(version=version, mock=True)
            return self.reply(200, json.dumps(menu, ensure_ascii=False).encode())
        file = (DOCS / (path.lstrip("/") or "index.html")).resolve()
        if DOCS not in file.parents or not file.is_file():
            return self.send_error(404)
        data = file.read_bytes()
        if file == DOCS / "index.html":
            mode = "admin" if self.local_admin() else "student"
            data = data.replace(b"<head>", f'<head><script>window.sharedMenuMode="{mode}"</script>'.encode(), 1)
        self.reply(200, data, mimetypes.guess_type(str(file))[0] or "application/octet-stream")

    def do_PUT(self):
        if self.path != "/api/menu":
            return self.send_error(404)
        if not self.local_admin() or self.headers.get("Origin") != "http://" + self.headers.get("Host", ""):
            return self.send_error(403)
        if self.headers.get_content_type() != "application/json":
            return self.send_error(415)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= MAX_BYTES:
                return self.send_error(413)
            menu = json.loads(self.rfile.read(length))
            if not valid_menu(menu) or type(menu.get("version")) is not int:
                return self.send_error(400)
            version = menu["version"]
            data = json.dumps({key: menu[key] for key in ("dishes", "stalls")}, ensure_ascii=False)
            with closing(sqlite3.connect(self.server.db)) as db, db:
                changed = db.execute("UPDATE menu SET version=version+1,data=? WHERE id=1 AND version=?",
                                     (data, version)).rowcount
            if not changed:
                return self.send_error(409)
            self.reply(200, json.dumps({"version": version + 1}).encode())
        except (ValueError, RecursionError):
            self.send_error(400)
        except sqlite3.Error:
            self.send_error(503)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--db", type=Path, default=Path.home() / ".must-lab" / "menu.sqlite3")
    args = parser.parse_args()
    args.db.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(args.db)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS menu(id INTEGER PRIMARY KEY, version INTEGER, data TEXT)")
        db.execute("INSERT OR IGNORE INTO menu VALUES(1,1,?)", ((ROOT / "initial-menu.json").read_text(encoding="utf8"),))
    with ThreadingHTTPServer(("0.0.0.0", args.port), MenuHandler) as server:
        server.db = args.db
        print(f"Admin: http://127.0.0.1:{server.server_port}/#admin", flush=True)
        for ip in sorted(set(socket.gethostbyname_ex(socket.gethostname())[2])):
            if not ip.startswith("127."):
                print(f"Students (same Wi-Fi): http://{ip}:{server.server_port}/", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
