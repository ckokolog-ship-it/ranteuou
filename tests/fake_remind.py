"""fake_remind.py -- the two ways of the reminders, without a phone or a mail server, for the tests of rv-api:

    FakeSms   the local server of "SMS Gateway for Android": POST /message {message, phoneNumbers}, basic auth;
              .sent (the messages, with the user and password it got), .status (202; 500: a phone that fails)
    FakeSmtp  an SMTP server (no TLS): EHLO, AUTH PLAIN, MAIL, RCPT, DATA, QUIT; .sent (from, to, auth, the text)
"""
import base64
import email
import email.header
import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class FakeSms:
    def __init__(self):
        self.sent = []
        self.status = 202
        fake = self

        class H(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
                auth = self.headers.get('Authorization', '')
                user = base64.b64decode(auth[6:]).decode() if auth.startswith('Basic ') else None
                if fake.status // 100 == 2:
                    fake.sent.append({'path': self.path, 'auth': user, **body})
                self.send_response(fake.status)
                out = json.dumps({'id': 'm%d' % len(fake.sent), 'state': 'Pending'}).encode()
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(out)))
                self.end_headers()
                self.wfile.write(out)

            def log_message(self, *a):
                pass

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), H)
        self.url = 'http://127.0.0.1:%d' % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class FakeSmtp:
    def __init__(self):
        self.sent = []
        self.sock = socket.socket()
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(('127.0.0.1', 0))
        self.sock.listen(8)
        self.port = self.sock.getsockname()[1]
        self.open = True
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self):
        while self.open:
            try:
                conn, _ = self.sock.accept()
            except OSError:
                return
            threading.Thread(target=self._one, args=(conn,), daemon=True).start()

    def _one(self, conn):
        f = conn.makefile('rb')

        def say(line):
            conn.sendall(line.encode() + b'\r\n')

        msg = {}
        say('220 fake ESMTP')
        try:
            while True:
                line = f.readline().decode().rstrip('\r\n')
                if not line:
                    return
                cmd = line.upper()
                if cmd.startswith('EHLO'):
                    say('250-fake')
                    say('250 AUTH PLAIN')
                elif cmd.startswith('AUTH PLAIN '):
                    _, user, pw = base64.b64decode(line[11:]).decode().split('\0')
                    msg['auth'] = (user, pw)
                    say('235 ok')
                elif cmd.startswith('MAIL FROM:'):
                    msg['from'] = line[10:].strip('<>')
                    say('250 ok')
                elif cmd.startswith('RCPT TO:'):
                    msg['to'] = line[8:].strip('<>')
                    say('250 ok')
                elif cmd == 'DATA':
                    say('354 go on')
                    data = b''
                    while not data.endswith(b'\r\n.\r\n'):
                        data += f.readline()
                    m = email.message_from_bytes(data[:-5])
                    msg['subject'] = str(email.header.make_header(email.header.decode_header(m['Subject'])))
                    msg['text'] = m.get_payload(decode=True).decode('utf-8')
                    self.sent.append(dict(msg))
                    say('250 queued')
                elif cmd == 'QUIT':
                    say('221 bye')
                    return
                else:
                    say('500 what')
        finally:
            conn.close()

    def close(self):
        self.open = False
        self.sock.close()
