package rv.api;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.UUID;

import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * A plain text email by SMTP, without a library: SSL (465: TLS from the start), STARTTLS (587: TLS after EHLO) or
 * NONE (25: only in the lab, to a server of the lab); AUTH PLAIN when a user is given. The certificate of the server
 * checked, its name too. The text UTF-8, base64; the subject encoded (RFC 2047). One recipient.
 */
final class Smtp {
    private Smtp() {
    }

    static void send(String host, int port, String security, String user, String password, String from, String to,
                     String subject, String text) throws IOException {
        for (String v : new String[] {host, from, to}) {
            if (v == null || v.isBlank() || v.matches("(?s).*[\\r\\n<>].*")) {
                throw new IOException("SMTP: the server, the sender and the recipient (one line each)");
            }
        }
        boolean ssl = "SSL".equals(security);
        boolean starttls = "STARTTLS".equals(security);
        Socket raw = new Socket();
        raw.connect(new InetSocketAddress(host, port), 10_000);
        raw.setSoTimeout(30_000);
        Socket s = ssl ? tls(raw, host, port) : raw;
        try {
            Conv c = new Conv(s);
            c.expect(220);
            c.cmd("EHLO rv-api", 250);
            if (starttls) {
                c.cmd("STARTTLS", 220);
                s = tls(s, host, port);
                c = new Conv(s);
                c.cmd("EHLO rv-api", 250);
            }
            if (user != null && !user.isBlank()) {
                String auth = Base64.getEncoder().encodeToString(
                        ("\0" + user + "\0" + (password == null ? "" : password)).getBytes(StandardCharsets.UTF_8));
                c.cmd("AUTH PLAIN " + auth, 235, "AUTH PLAIN ***");
            }
            c.cmd("MAIL FROM:<" + from.trim() + ">", 250);
            c.cmd("RCPT TO:<" + to.trim() + ">", 250, 251);
            c.cmd("DATA", 354);
            StringBuilder m = new StringBuilder();
            m.append("From: ").append(from.trim()).append("\r\n");
            m.append("To: ").append(to.trim()).append("\r\n");
            m.append("Subject: =?UTF-8?B?")
                    .append(Base64.getEncoder().encodeToString(subject.replaceAll("[\\r\\n]+", " ").getBytes(StandardCharsets.UTF_8)))
                    .append("?=\r\n");
            m.append("Date: ").append(DateTimeFormatter.RFC_1123_DATE_TIME.format(ZonedDateTime.now())).append("\r\n");
            m.append("Message-ID: <").append(UUID.randomUUID()).append("@rv-api>\r\n");
            m.append("MIME-Version: 1.0\r\n");
            m.append("Content-Type: text/plain; charset=UTF-8\r\n");
            m.append("Content-Transfer-Encoding: base64\r\n\r\n");
            m.append(Base64.getMimeEncoder(76, "\r\n".getBytes(StandardCharsets.US_ASCII))
                    .encodeToString(text.getBytes(StandardCharsets.UTF_8))).append("\r\n.");
            c.cmd(m.toString(), 250, "(the message)");
            try {
                c.cmd("QUIT", 221);
            } catch (IOException e) {
                // (sent already: a server that closes at once is fine)
            }
        } finally {
            s.close();
        }
    }

    private static Socket tls(Socket under, String host, int port) throws IOException {
        SSLSocket t = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(under, host, port, true);
        SSLParameters p = t.getSSLParameters();
        p.setEndpointIdentificationAlgorithm("HTTPS");          // (the name of the server in its certificate)
        t.setSSLParameters(p);
        t.startHandshake();
        return t;
    }

    /** the conversation: a command, its answer (the lines "250-..." until "250 ...") */
    private static final class Conv {
        private final BufferedReader in;
        private final OutputStream out;

        Conv(Socket s) throws IOException {
            in = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8));
            out = s.getOutputStream();
        }

        void cmd(String line, int... ok) throws IOException {
            cmd(line, ok, line);
        }

        void cmd(String line, int ok, String shown) throws IOException {
            cmd(line, new int[] {ok}, shown);
        }

        private void cmd(String line, int[] ok, String shown) throws IOException {
            out.write((line + "\r\n").getBytes(StandardCharsets.UTF_8));
            out.flush();
            int code = reply();
            for (int k : ok) {
                if (k == code) {
                    return;
                }
            }
            throw new IOException("SMTP: " + (shown.length() > 60 ? shown.substring(0, 60) : shown) + " -> " + last);
        }

        void expect(int ok) throws IOException {
            int code = reply();
            if (code != ok) {
                throw new IOException("SMTP: the server said " + last);
            }
        }

        private String last = "";

        private int reply() throws IOException {
            String l;
            do {
                l = in.readLine();
                if (l == null) {
                    throw new IOException("SMTP: the server closed the connection" + (last.isEmpty() ? "" : " (" + last + ")"));
                }
                last = l;
            } while (l.length() > 3 && l.charAt(3) == '-');
            try {
                return Integer.parseInt(l.substring(0, Math.min(3, l.length())));
            } catch (NumberFormatException e) {
                throw new IOException("SMTP: not an answer: " + l);
            }
        }
    }
}
