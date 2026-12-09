"""fake_bank.py -- a little bank for the tests: only what rv-api asks of it, the login of a user (its password
checked, a wrong one 401, a locked user 423; mode 'gone': 500) and the logout of the session it gave."""
import http.server
import json
import threading


class FakeBank:
    def __init__(self, people, locked=()):
        self.people = dict(people)          # username -> password
        self.locked = set(locked)
        self.mode = 'up'
        self.logins = []
        self.logouts = []
        bank = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def answer(self, status, body):
                b = json.dumps(body).encode()
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(b)))
                self.end_headers()
                self.wfile.write(b)

            def do_POST(self):
                n = int(self.headers.get('Content-Length') or 0)
                body = json.loads(self.rfile.read(n) or b'{}')
                if self.path == '/api/auth/login':
                    name = body.get('username')
                    bank.logins.append(name)
                    if bank.mode == 'gone':
                        return self.answer(500, {'error': 'db_error', 'message': 'down'})
                    if name in bank.locked:
                        return self.answer(423, {'error': 'locked', 'message': 'locked'})
                    if bank.people.get(name) != body.get('password'):
                        return self.answer(401, {'error': 'bad_login', 'message': 'wrong'})
                    return self.answer(200, {'token': 't-' + name, 'username': name, 'role': 'TELLER'})
                if self.path == '/api/auth/logout':
                    bank.logouts.append((self.headers.get('Authorization') or '')[len('Bearer '):])
                    return self.answer(200, {'ok': True})
                return self.answer(404, {'error': 'not_found'})

        self.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H)
        self.url = 'http://127.0.0.1:%d' % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
