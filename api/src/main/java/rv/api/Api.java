package rv.api;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.sql.Blob;
import java.sql.CallableStatement;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.sql.Types;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The REST service of the appointments (/api/...). Every call but the login (and a file seen with its ticket) with
 * the token of a session (Authorization: Bearer ...). What each role may do (db/RV_AUTH.sql): VIEW the diary, DESK
 * the clients and the appointments, DOCTOR the files of the clients too, ADMIN the doctors, services, hours, days
 * off, users. The rules themselves are in the database (RV_CORE): its errors RV-1xx come back as 400 with their words.
 *
 * <pre>
 *   POST /api/auth/login {username, password}       the password asked of the bank; a session here
 *   POST /api/auth/logout                GET /api/me
 *   GET  /api/lists                      the resources, the services, the settings (for the forms)
 *   GET  /api/agenda?from&to&resource_id                     the appointments (VIEW: without phone and AMKA)
 *   GET  /api/slots?resource_id&day&service_id               the free times                          (DESK)
 *   POST /api/appts {client_id, resource_id, service_id, starts_at, note, force}                      (DESK)
 *   POST /api/appts/{id}/move {starts_at, resource_id, force}  /status {status, reason}  /note {note}  (DESK)
 *   POST /api/appts/{id}/pay {amount, method CASH|CARD}  POST /api/payments/{id}/cancel {reason}      (DESK)
 *   GET  /api/payments?from&to           paid or cancelled in those days, no client: the book of income and
 *                                        expenses (its link RV) reads them                            (VIEW)
 *   GET  /api/clients?q                  POST /api/clients {last_name, first_name, phone, email, birth_date, amka, note}
 *   GET  /api/clients/{id}               its card, appointments, files (DOCTOR), who looked (ADMIN)   (DESK)
 *   POST /api/clients/{id} {same}        POST /api/clients/{id}/active {active}                        (DESK)
 *   POST /api/clients/{id}/files {kind, file_name, mime, bytes, appt_id, taken_on, note}  a new file (DOCTOR)
 *   POST /api/files/{id}/chunk?offset=N  (its bytes, at most 8 MB)        POST /api/files/{id}/done   (DOCTOR)
 *   POST /api/files/{id}/ticket          a link to see it, a few minutes: GET /api/files/{id}/content?t=...
 *   POST /api/files/{id}/hide {reason}   POST /api/files/{id}/note {taken_on, note}                    (DOCTOR)
 *   POST /api/clients/{id}/thumbs        the previews of its images: {file id: GET /api/files/{id}/thumb?t=...}
 *   POST /api/files/{id}/comments {body} a comment on an exam     POST /api/comments/{id}/drop (its writer)  (DOCTOR)
 *   POST /api/clients/{id}/meds {drug, dose, how, start_on, end_on, appt_id, note}  a drug it takes      (DOCTOR)
 *   POST /api/meds/{id}/stop {reason, on}   POST /api/clients/{id}/allergies {allergies}  (each: its medication)
 *   GET  /api/setup                      resources and their hours, services, days off, settings      (ADMIN)
 *   POST /api/resources {id, name, kind, username, color, active}   POST /api/resources/{id}/hours [{dow, from, to}]
 *   POST /api/services {id, name, minutes, price, color, active}    POST /api/off {resource_id, from, to, reason}
 *   POST /api/off/{id}/drop              POST /api/settings {name: value}                              (ADMIN)
 *   GET  /api/users                      POST /api/users {username, full_name, role, active}           (ADMIN)
 *   GET  /api/health                     (no login) the service and its database
 * </pre>
 */
final class Api {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final List<String> ROLES = List.of("VIEW", "DESK", "DOCTOR", "ADMIN");
    /** a piece of an upload: at most this (the page sends 4 MB) */
    static final int CHUNK_MAX = 8 * 1024 * 1024;
    /** shown in the page as they are; any other kind only downloaded (an HTML or SVG is never run here) */
    private static final Pattern INLINE = Pattern.compile(
            "image/(png|jpeg|gif|webp|bmp)|video/(mp4|webm|ogg|quicktime)|application/pdf");
    /** the previews: of these images, up to this size; their longer side */
    private static final Pattern THUMB_OF = Pattern.compile("image/(png|jpeg|gif|bmp)");
    private static final long THUMB_MAX_BYTES = 200L * 1024 * 1024;
    private static final int THUMB = 320;
    private static final Pattern RANGE = Pattern.compile("bytes=(\\d*)-(\\d*)");
    private final Db db;
    private final Bank bank;
    private final Remind remind;

    Api(Db db, Bank bank, Remind remind) {
        this.db = db;
        this.bank = bank;
        this.remind = remind;
    }

    record User(String username, String role, String tokenHash) {
        boolean may(String need) {
            return ROLES.indexOf(role) >= ROLES.indexOf(need);
        }
    }

    void register(HttpServer server) {
        server.createContext("/api/", this::handle);
    }

    private void handle(HttpExchange ex) throws IOException {
        try {
            String method = ex.getRequestMethod();
            String[] p = ex.getRequestURI().getPath().substring("/api/".length()).split("/");
            // a file itself: streamed, not JSON
            if (("GET".equals(method) || "HEAD".equals(method)) && p.length == 3 && "files".equals(p[0])
                    && "content".equals(p[2])) {
                content(ex, Http.id(p[1]));
                return;
            }
            if ("GET".equals(method) && p.length == 3 && "files".equals(p[0]) && "thumb".equals(p[2])) {
                thumb(ex, Http.id(p[1]));
                return;
            }
            Object out;
            try (Connection c = db.connection()) {
                try {
                    out = route(c, ex, method, p);
                    c.commit();
                } catch (SQLException | RuntimeException e) {
                    c.rollback();
                    throw e;
                } finally {
                    Db.exec(c, "begin dbms_session.clear_identifier; end;");
                }
            }
            Http.send(ex, 200, out);
        } catch (Http.Fail f) {
            sendError(ex, f);
        } catch (SQLException e) {
            sendError(ex, Http.fromSql(e));
        } catch (RuntimeException | Error e) {
            System.err.println("== rv-api: " + e);
            e.printStackTrace();
            sendError(ex, new Http.Fail(500, "error", "internal error"));
        } finally {
            ex.close();                         // (after the answer: an error too gets its words)
        }
    }

    private static void sendError(HttpExchange ex, Http.Fail f) throws IOException {
        if (ex.getResponseCode() != -1) {
            return;                             // (the headers went already: a stream cut in the middle)
        }
        Http.send(ex, f.status, Http.error(f.code, f.getMessage()));
    }

    private Object route(Connection c, HttpExchange ex, String method, String[] p) throws SQLException, IOException {
        boolean get = "GET".equals(method);
        if (!get && !"POST".equals(method)) {
            throw new Http.Fail(405, "method", "GET or POST");
        }
        if (get && p.length == 1 && "health".equals(p[0])) {
            Db.rows(c, "select 1 from dual");
            return Map.of("ok", true);
        }
        if (!get && p.length == 2 && "auth".equals(p[0]) && "login".equals(p[1])) {
            return login(c, ex, Http.body(ex));
        }
        User u = user(c, ex);
        Db.exec(c, "begin dbms_session.set_identifier(?); end;", u.username());
        Map<String, String> q = Http.query(ex);
        if (!get && p.length == 3 && "files".equals(p[0]) && "chunk".equals(p[2])) {
            return chunk(c, u, Http.id(p[1]), q, ex);           // (raw bytes, not JSON)
        }
        if (!get && "resources".equals(p[0])) {
            // (a list of hours: a JSON array)
            return admin(c, u, p, Http.bodyAny(ex));
        }
        return get ? get(c, u, p, q) : post(c, u, p, Http.body(ex));
    }

    // -- the login -------------------------------------------------------------------------------------------

    private Object login(Connection c, HttpExchange ex, Map<String, Object> in) throws SQLException {
        String name = Http.text(in, "username", true).trim().toLowerCase(Locale.ROOT);
        String pw = Http.text(in, "password", true);
        if (Db.rows(c, "select 1 from rv_user where username = ? and active = 'Y'", name).isEmpty()) {
            // (asked of the bank all the same: a wrong password is counted there, whoever it is)
            bank.check(name, pw);
            throw new Http.Fail(403, "RV-140", "Ο χρήστης " + name + " δεν έχει πρόσβαση στα ραντεβού: τον προσθέτει ένας ADMIN");
        }
        bank.check(name, pw);
        String token = token();
        try (CallableStatement cs = c.prepareCall("begin rv_auth.open_session(?, ?, ?, ?, ?); end;")) {
            cs.setString(1, name);
            cs.setString(2, hash(token));
            cs.setString(3, client(ex));
            cs.registerOutParameter(4, Types.VARCHAR);
            cs.registerOutParameter(5, Types.TIMESTAMP);
            cs.execute();
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("token", token);
            out.put("username", name);
            out.put("role", cs.getString(4));
            out.put("expires", cs.getTimestamp(5).toLocalDateTime().toString());
            return out;
        }
    }

    private User user(Connection c, HttpExchange ex) throws SQLException {
        String h = ex.getRequestHeaders().getFirst("Authorization");
        if (h == null || !h.startsWith("Bearer ") || h.length() < 20) {
            throw new Http.Fail(401, "login", "Χρειάζεται σύνδεση");
        }
        String th = hash(h.substring("Bearer ".length()).trim());
        try (CallableStatement cs = c.prepareCall("begin rv_auth.check_session(?, ?, ?); end;")) {
            cs.setString(1, th);
            cs.registerOutParameter(2, Types.VARCHAR);
            cs.registerOutParameter(3, Types.VARCHAR);
            cs.execute();
            return new User(cs.getString(2), cs.getString(3), th);
        }
    }

    private static String token() {
        byte[] t = new byte[32];
        RANDOM.nextBytes(t);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(t);
    }

    static String hash(String token) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String client(HttpExchange ex) {
        String f = ex.getRequestHeaders().getFirst("X-Forwarded-For");
        return f != null ? f.split(",")[0].trim() : ex.getRemoteAddress().getAddress().getHostAddress();
    }

    private static void need(User u, String role) {
        if (!u.may(role)) {
            throw new Http.Fail(403, "forbidden", "Χρειάζεται ρόλος " + role);
        }
    }

    // -- reads -------------------------------------------------------------------------------------------------

    private static final String AGENDA = """
            select id, starts_at, ends_at, status, note, cancel_reason, client_id, last_name, first_name, phone, amka,
                   resource_id, resource_name, resource_color, service_id, service_name, service_color, minutes, files,
                   price, payment_id, paid, paid_method, reminded, created_by, changed_by
            from rv_agenda
            """;

    private Object get(Connection c, User u, String[] p, Map<String, String> q) throws SQLException {
        switch (p[0]) {
            case "me" -> {
                return Map.of("username", u.username(), "role", u.role());
            }
            case "lists" -> {
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("resources", Db.rows(c, "select id, name, kind, color, active from rv_resource order by active desc, name"));
                out.put("services", Db.rows(c, "select id, name, minutes, price, color, active from rv_service order by active desc, name"));
                out.put("hours", Db.rows(c, "select resource_id, dow, min_from, min_to from rv_hours order by resource_id, dow, min_from"));
                out.put("slot_min", Integer.parseInt(setting(c, "SLOT_MIN", "15")));
                out.put("max_file_mb", Integer.parseInt(setting(c, "MAX_FILE_MB", "2048")));
                out.put("chunk", 4 * 1024 * 1024);
                return out;
            }
            case "agenda" -> {
                LocalDate from = Http.date(q, "from", LocalDate.now());
                LocalDate to = Http.date(q, "to", from);
                if (to.isBefore(from) || to.isAfter(from.plusDays(62))) {
                    throw new Http.Fail(400, "bad_range", "έως 62 ημέρες");
                }
                String res = q.get("resource_id");
                List<Map<String, Object>> rows = Db.rows(c, AGENDA + """
                         where starts_at >= ? and starts_at < ? + 1 and (? is null or resource_id = ?)
                         order by starts_at, resource_name""", from, to, blank(res), blank(res));
                if (!u.may("DESK")) {
                    for (Map<String, Object> r : rows) {         // the diary only: who and when
                        r.remove("phone");
                        r.remove("amka");
                        r.remove("note");
                    }
                }
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("rows", rows);
                out.put("off", Db.rows(c, """
                        select id, resource_id, day_from, day_to, reason from rv_off
                         where day_to >= ? and day_from <= ? order by day_from""", from, to));
                return out;
            }
            case "payments" -> {
                LocalDate from = Http.date(q, "from", LocalDate.now());
                LocalDate to = Http.date(q, "to", from);
                if (to.isBefore(from) || to.isAfter(from.plusDays(800))) {
                    throw new Http.Fail(400, "bad_range", "έως 800 ημέρες");
                }
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("rows", Db.rows(c, """
                        select id, appt_id, amount, method, paid_at, paid_on, status, cancelled_at, cancel_reason,
                               starts_at, service_name, resource_name
                        from rv_payments
                        where paid_at >= ? and paid_at < ? + 1 or cancelled_at >= ? and cancelled_at < ? + 1
                        order by id""", from, to, from, to));
                return out;
            }
            case "reminders" -> {
                need(u, "DESK");
                LocalDate from = Http.date(q, "from", LocalDate.now().minusDays(7));
                LocalDate to = Http.date(q, "to", LocalDate.now());
                if (to.isBefore(from) || to.isAfter(from.plusDays(62))) {
                    throw new Http.Fail(400, "bad_range", "έως 62 ημέρες");
                }
                Map<String, Object> out = new LinkedHashMap<>(remind.state(c));
                out.put("rows", Db.rows(c, """
                        select id, appt_id, channel, sent_to, starts_at, status, tries, taken_at, sent_at, error,
                               client_id, last_name, first_name, appt_status, resource_name
                        from rv_reminders where taken_at >= ? and taken_at < ? + 1
                        order by taken_at desc, id desc fetch first 500 rows only""", from, to));
                return out;
            }
            case "slots" -> {
                need(u, "DESK");
                return Db.rows(c, "select starts_at, ends_at from table(rv_core.free_slots(?, ?, ?)) order by 1",
                        Http.id(req(q, "resource_id")), Http.date(q, "day", LocalDate.now()), Http.id(req(q, "service_id")));
            }
            case "clients" -> {
                need(u, "DESK");
                if (p.length == 1) {
                    String s = q.getOrDefault("q", "").trim();
                    String like = "%" + s.toUpperCase(Locale.ROOT) + "%";
                    return Db.rows(c, """
                            select client_id id, last_name, first_name, phone, amka, active, last_visit, next_appt, visits, files
                            from rv_client_last
                            where ? is null or upper(last_name || ' ' || first_name) like ? or upper(first_name || ' ' || last_name) like ?
                               or replace(phone, ' ') like replace(?, ' ') or amka = ?
                            order by active desc, last_name, first_name
                            fetch first 100 rows only""", blank(s), like, like, "%" + s + "%", s);
                }
                return card(c, u, Http.id(p[1]));
            }
            case "setup" -> {
                need(u, "ADMIN");
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("resources", Db.rows(c, "select id, name, kind, username, color, active from rv_resource order by name"));
                out.put("hours", Db.rows(c, "select resource_id, dow, min_from, min_to from rv_hours order by resource_id, dow, min_from"));
                out.put("services", Db.rows(c, "select id, name, minutes, price, color, active from rv_service order by name"));
                out.put("off", Db.rows(c, """
                        select o.id, o.resource_id, r.name resource_name, o.day_from, o.day_to, o.reason
                        from rv_off o left join rv_resource r on r.id = o.resource_id
                        where o.day_to >= trunc(sysdate) - 30 order by o.day_from"""));
                out.put("settings", Db.rows(c, "select name, value from rv_setting order by name"));
                return out;
            }
            case "users" -> {
                need(u, "ADMIN");
                return Db.rows(c, "select username, full_name, role, active, last_login from rv_user order by username");
            }
            default -> throw new Http.Fail(404, "not_found", "no such endpoint");
        }
    }

    /** the card of a client: its appointments; its files for a doctor; who looked at it for an admin */
    private Object card(Connection c, User u, long id) throws SQLException {
        List<Map<String, Object>> cl = Db.rows(c, """
                select id, last_name, first_name, phone, email, birth_date, amka, note, active, remind, created_at,
                       created_by, changed_at, changed_by
                from rv_client where id = ?""", id);
        if (cl.isEmpty()) {
            throw new Http.Fail(404, "not_found", "Δεν υπάρχει πελάτης " + id);
        }
        Db.exec(c, "begin rv_core.seen('CLIENT', ?, 'VIEW'); end;", id);
        Map<String, Object> out = new LinkedHashMap<>(cl.get(0));
        out.put("appts", Db.rows(c, AGENDA + " where client_id = ? order by starts_at desc", id));
        if (u.may("DOCTOR")) {
            out.putAll(meds(c, id));
            out.put("files", Db.rows(c, """
                    select id, appt_id, kind, file_name, mime, bytes, taken_on, note, status, hide_reason, created_at,
                           created_by, appt_at, has_thumb, comments
                    from rv_client_files where client_id = ? order by nvl(taken_on, trunc(created_at)) desc, id desc""", id));
            out.put("comments", Db.rows(c, """
                    select m.id, m.file_id, m.body, m.created_at, m.created_by
                    from rv_comment m join rv_file f on f.id = m.file_id
                    where f.client_id = ? and m.dropped_at is null order by m.created_at, m.id""", id));
        }
        if (u.may("ADMIN")) {
            out.put("access", Db.rows(c, """
                    select to_char(at, 'YYYY-MM-DD"T"HH24:MI:SS') at, username, what, ref_id, action
                    from rv_access where client_id = ? order by at desc fetch first 200 rows only""", id));
        }
        return out;
    }

    // -- writes ------------------------------------------------------------------------------------------------

    private Object post(Connection c, User u, String[] p, Map<String, Object> in) throws SQLException, IOException {
        switch (p[0]) {
            case "auth" -> {
                if (p.length == 2 && "logout".equals(p[1])) {
                    Db.exec(c, "begin rv_auth.close_session(?); end;", u.tokenHash());
                    return Map.of("ok", true);
                }
            }
            case "appts" -> {
                need(u, "DESK");
                if (p.length == 1) {
                    long id = callId(c, "rv_core.book(?, ?, ?, ?, ?, ?)", reqId(in, "client_id"),
                            reqId(in, "resource_id"), reqId(in, "service_id"),
                            time(in, "starts_at"), Http.text(in, "note", false), flag(in, "force"));
                    return appt(c, id);
                }
                long id = Http.id(p[1]);
                switch (p.length == 3 ? p[2] : "") {
                    case "move" -> Db.exec(c, "begin rv_core.move(?, ?, ?, ?); end;", id, time(in, "starts_at"),
                            idOrNull(in, "resource_id"), flag(in, "force"));
                    case "status" -> Db.exec(c, "begin rv_core.set_status(?, ?, ?); end;", id,
                            Http.text(in, "status", true), Http.text(in, "reason", false));
                    case "note" -> Db.exec(c, "begin rv_core.set_note(?, ?); end;", id, Http.text(in, "note", false));
                    case "pay" -> callId(c, "rv_core.pay(?, ?, ?)", id, Http.decimal(in, "amount", null),
                            Http.text(in, "method", false));
                    default -> throw new Http.Fail(404, "not_found", "no such endpoint");
                }
                return appt(c, id);
            }
            case "payments" -> {
                need(u, "DESK");
                if (p.length != 3 || !"cancel".equals(p[2])) {
                    throw new Http.Fail(404, "not_found", "no such endpoint");
                }
                long id = Http.id(p[1]);
                Db.exec(c, "begin rv_core.cancel_payment(?, ?); end;", id, Http.text(in, "reason", false));
                return appt(c, ((Number) Db.rows(c, "select appt_id from rv_payment where id = ?", id).get(0).get("appt_id")).longValue());
            }
            case "clients" -> {
                need(u, "DESK");
                if (p.length == 1) {
                    long id = callId(c, "rv_core.add_client(?, ?, ?, ?, ?, ?, ?)", Http.text(in, "last_name", false),
                            Http.text(in, "first_name", false), Http.text(in, "phone", false), Http.text(in, "email", false),
                            day(in, "birth_date"), Http.text(in, "amka", false), Http.text(in, "note", false));
                    remindOf(c, id, in);
                    return card(c, u, id);
                }
                long id = Http.id(p[1]);
                if (p.length == 2) {
                    Db.exec(c, "begin rv_core.set_client(?, ?, ?, ?, ?, ?, ?, ?); end;", id, Http.text(in, "last_name", false),
                            Http.text(in, "first_name", false), Http.text(in, "phone", false), Http.text(in, "email", false),
                            day(in, "birth_date"), Http.text(in, "amka", false), Http.text(in, "note", false));
                    remindOf(c, id, in);
                    return card(c, u, id);
                }
                if (p.length == 3 && "active".equals(p[2])) {
                    Db.exec(c, "begin rv_core.set_client_active(?, ?); end;", id, Http.text(in, "active", true));
                    return card(c, u, id);
                }
                if (p.length == 3 && "thumbs".equals(p[2])) {
                    need(u, "DOCTOR");
                    Map<String, Object> urls = new LinkedHashMap<>();
                    for (Map<String, Object> f : Db.rows(c, "select id from rv_file where client_id = ? "
                            + "and status in ('R', 'H') and thumb is not null", id)) {
                        long fid = ((Number) f.get("id")).longValue();
                        String t = token();
                        Db.exec(c, "begin rv_auth.new_ticket(?, ?, ?); end;", hash(t), u.username(), fid);
                        urls.put(String.valueOf(fid), "/api/files/" + fid + "/thumb?t=" + t);
                    }
                    return urls;
                }
                if (p.length == 3 && "meds".equals(p[2])) {
                    need(u, "DOCTOR");
                    callId(c, "rv_core.add_med(?, ?, ?, ?, ?, ?, ?, ?)", id, Http.text(in, "drug", false),
                            Http.text(in, "dose", false), Http.text(in, "how", false), day(in, "start_on"),
                            day(in, "end_on"), idOrNull(in, "appt_id"), Http.text(in, "note", false));
                    return meds(c, id);
                }
                if (p.length == 3 && "allergies".equals(p[2])) {
                    need(u, "DOCTOR");
                    Db.exec(c, "begin rv_core.set_allergies(?, ?); end;", id, Http.text(in, "allergies", false));
                    return meds(c, id);
                }
                if (p.length == 3 && "files".equals(p[2])) {
                    need(u, "DOCTOR");
                    Object b = in.get("bytes");
                    long bytes = b == null ? 0 : (long) Double.parseDouble(String.valueOf(b));
                    long max = Long.parseLong(setting(c, "MAX_FILE_MB", "2048")) * 1048576L;
                    if (bytes <= 0 || bytes > max) {
                        throw new Http.Fail(400, "RV-137", "Το αρχείο: από 1 byte έως " + max / 1048576 + " MB");
                    }
                    long f = callId(c, "rv_core.new_file(?, ?, ?, ?, ?, ?, ?)", id, Http.text(in, "kind", true),
                            Http.text(in, "file_name", true), Http.text(in, "mime", false) == null
                                    ? "application/octet-stream" : Http.text(in, "mime", false),
                            idOrNull(in, "appt_id"), day(in, "taken_on"), Http.text(in, "note", false));
                    return Map.of("id", f, "chunk", 4 * 1024 * 1024);
                }
            }
            case "files" -> {
                need(u, "DOCTOR");
                long id = Http.id(p[1]);
                switch (p.length == 3 ? p[2] : "") {
                    case "done" -> {
                        return done(c, id);
                    }
                    case "ticket" -> {
                        if (Db.rows(c, "select 1 from rv_file where id = ? and status in ('R', 'H')", id).isEmpty()) {
                            throw new Http.Fail(404, "not_found", "Δεν υπάρχει αρχείο " + id);
                        }
                        String t = token();
                        Db.exec(c, "begin rv_auth.new_ticket(?, ?, ?); end;", hash(t), u.username(), id);
                        return Map.of("url", "/api/files/" + id + "/content?t=" + t);
                    }
                    case "hide" -> {
                        Db.exec(c, "begin rv_core.hide_file(?, ?); rv_core.seen('FILE', ?, 'HIDE'); end;", id,
                                Http.text(in, "reason", false), id);
                        return Map.of("ok", true);
                    }
                    case "note" -> {
                        Db.exec(c, "begin rv_core.set_file_note(?, ?, ?); end;", id, day(in, "taken_on"),
                                Http.text(in, "note", false));
                        return Map.of("ok", true);
                    }
                    case "comments" -> {
                        callId(c, "rv_core.add_comment(?, ?)", id, Http.text(in, "body", false));
                        return comments(c, id);
                    }
                    default -> throw new Http.Fail(404, "not_found", "no such endpoint");
                }
            }
            case "meds" -> {
                need(u, "DOCTOR");
                if (p.length == 3 && "stop".equals(p[2])) {
                    long id = Http.id(p[1]);
                    List<Map<String, Object>> m = Db.rows(c, "select client_id from rv_med where id = ?", id);
                    if (m.isEmpty()) {
                        throw new Http.Fail(404, "not_found", "Δεν υπάρχει αγωγή " + id);
                    }
                    Db.exec(c, "begin rv_core.stop_med(?, ?, ?); end;", id, Http.text(in, "reason", false), day(in, "on"));
                    return meds(c, ((Number) m.get(0).get("client_id")).longValue());
                }
            }
            case "comments" -> {
                need(u, "DOCTOR");
                if (p.length == 3 && "drop".equals(p[2])) {
                    long id = Http.id(p[1]);
                    List<Map<String, Object>> f = Db.rows(c, "select file_id from rv_comment where id = ?", id);
                    if (f.isEmpty()) {
                        throw new Http.Fail(404, "not_found", "Δεν υπάρχει σχόλιο " + id);
                    }
                    Db.exec(c, "begin rv_core.drop_comment(?); end;", id);       // (RV-152: none, or not yours)
                    return comments(c, ((Number) f.get(0).get("file_id")).longValue());
                }
            }
            case "reminders" -> {
                need(u, "ADMIN");
                if (p.length == 2 && "run".equals(p[1])) {
                    return remind.run();
                }
                if (p.length == 2 && "test".equals(p[1])) {
                    try {
                        remind.test(c, Http.text(in, "channel", true), Http.text(in, "to", true));
                    } catch (IOException e) {
                        throw new Http.Fail(502, "not_sent", "Δεν στάλθηκε: " + e.getMessage());
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        throw new Http.Fail(502, "not_sent", "Δεν στάλθηκε");
                    }
                    return Map.of("ok", true);
                }
            }
            case "off", "services", "settings", "users" -> {
                return admin(c, u, p, in);
            }
            default -> {
                // below
            }
        }
        throw new Http.Fail(404, "not_found", "no such endpoint");
    }

    private Object admin(Connection c, User u, String[] p, Object body) throws SQLException {
        need(u, "ADMIN");
        Map<String, Object> in = body instanceof Map<?, ?> ? asMap(body) : Map.of();
        switch (p[0]) {
            case "resources" -> {
                if (p.length == 1 || p.length == 2) {
                    long id = callId(c, "rv_core.set_resource(?, ?, ?, ?, ?, ?)", idOrNull(in, "id"),
                            Http.text(in, "name", false), Http.text(in, "kind", false), Http.text(in, "username", false),
                            Http.text(in, "color", false), Http.text(in, "active", false));
                    return Map.of("id", id);
                }
                if (p.length == 3 && "hours".equals(p[2])) {
                    long id = Http.id(p[1]);
                    if (!(body instanceof List<?> list)) {
                        throw new Http.Fail(400, "bad_json", "a list of {dow, from, to}");
                    }
                    Db.exec(c, "begin rv_core.clear_hours(?); end;", id);
                    for (Object o : list) {
                        Map<String, Object> h = asMap(o);
                        Db.exec(c, "begin rv_core.add_hours(?, ?, ?, ?); end;", id, intOf(h, "dow"), intOf(h, "from"), intOf(h, "to"));
                    }
                    return Map.of("ok", true);
                }
            }
            case "services" -> {
                long id = callId(c, "rv_core.set_service(?, ?, ?, ?, ?, ?)", idOrNull(in, "id"), Http.text(in, "name", false),
                        intOrNull(in, "minutes"), Http.decimal(in, "price", null), Http.text(in, "color", false),
                        Http.text(in, "active", false));
                return Map.of("id", id);
            }
            case "off" -> {
                if (p.length == 1) {
                    long id = callId(c, "rv_core.add_off(?, ?, ?, ?)", idOrNull(in, "resource_id"), day(in, "from"),
                            day(in, "to"), Http.text(in, "reason", false));
                    return Map.of("id", id);
                }
                if (p.length == 3 && "drop".equals(p[2])) {
                    Db.exec(c, "begin rv_core.drop_off(?); end;", Http.id(p[1]));
                    return Map.of("ok", true);
                }
            }
            case "settings" -> {
                for (Map.Entry<String, Object> e : in.entrySet()) {
                    Db.exec(c, "begin rv_core.set_setting(?, ?); end;", e.getKey(), String.valueOf(e.getValue()));
                }
                return Map.of("ok", true);
            }
            case "users" -> {
                Db.exec(c, "begin rv_auth.set_user(?, ?, ?, ?); end;", Http.text(in, "username", true),
                        Http.text(in, "full_name", false), Http.text(in, "role", true), Http.text(in, "active", false));
                return Map.of("ok", true);
            }
            default -> {
                // below
            }
        }
        throw new Http.Fail(404, "not_found", "no such endpoint");
    }

    // the medication of a client: its allergies, the drugs (taking them first, then the latest)
    private static Map<String, Object> meds(Connection c, long clientId) throws SQLException {
        Map<String, Object> out = new LinkedHashMap<>();
        List<Map<String, Object>> a = Db.rows(c, "select allergies from rv_client where id = ?", clientId);
        out.put("allergies", a.isEmpty() ? null : a.get(0).get("allergies"));
        out.put("meds", Db.rows(c, """
                select id, appt_id, drug, dose, how, start_on, end_on, note, stopped_on, stop_reason, created_at, created_by,
                       stopped_by, appt_at, state
                from rv_client_meds where client_id = ?
                order by case state when 'A' then 0 else 1 end, nvl(stopped_on, nvl(end_on, start_on)) desc, id desc""",
                clientId));
        return out;
    }

    private static Object comments(Connection c, long fileId) throws SQLException {
        return Db.rows(c, """
                select id, file_id, body, created_at, created_by from rv_comment
                where file_id = ? and dropped_at is null order by created_at, id""", fileId);
    }

    // the client agreed to the reminders (remind: Y) or not (N); not given: as it was
    private static void remindOf(Connection c, long id, Map<String, Object> in) throws SQLException {
        String r = Http.text(in, "remind", false);
        if (r != null) {
            Db.exec(c, "begin rv_core.set_client_remind(?, ?); end;", id, r);
        }
    }

    private static Object appt(Connection c, long id) throws SQLException {
        return Db.rows(c, AGENDA + " where id = ?", id).get(0);
    }

    // -- the files ---------------------------------------------------------------------------------------------

    /** a piece of an upload, at its offset (the length so far; a piece it has already, sent again: not written twice) */
    private Object chunk(Connection c, User u, long id, Map<String, String> q, HttpExchange ex) throws SQLException, IOException {
        need(u, "DOCTOR");
        long offset;
        try {
            offset = Long.parseLong(req(q, "offset"));
        } catch (NumberFormatException e) {
            throw new Http.Fail(400, "bad_number", "offset: a number");
        }
        byte[] b = ex.getRequestBody().readNBytes(CHUNK_MAX + 1);
        if (b.length == 0 || b.length > CHUNK_MAX) {
            throw new Http.Fail(413, "too_large", "ένα κομμάτι: 1 byte έως " + CHUNK_MAX / 1048576 + " MB");
        }
        try (PreparedStatement st = c.prepareStatement(
                "select content, created_by from rv_file where id = ? and status = 'U' for update")) {
            st.setLong(1, id);
            try (ResultSet rs = st.executeQuery()) {
                if (!rs.next()) {
                    throw new Http.Fail(404, "not_found", "Το αρχείο " + id + " δεν ανεβαίνει τώρα");
                }
                if (!u.username().equals(rs.getString(2))) {
                    throw new Http.Fail(403, "forbidden", "Το ανεβάζει άλλος χρήστης");
                }
                Blob blob = rs.getBlob(1);
                long len = blob.length();
                long max = Long.parseLong(setting(c, "MAX_FILE_MB", "2048")) * 1048576L;
                if (offset == len) {
                    if (len + b.length > max) {
                        throw new Http.Fail(400, "RV-137", "Το αρχείο είναι πάνω από " + max / 1048576 + " MB");
                    }
                    try (OutputStream o = blob.setBinaryStream(len + 1)) {
                        o.write(b);
                    }
                    len += b.length;
                } else if (offset > len || offset + b.length > len) {  // (not a piece it has already: one missing)
                    throw new Http.Fail(409, "offset", "Ανέβηκαν " + len + " bytes, όχι " + offset);
                }
                return Map.of("bytes", len);
            }
        }
    }

    /** the upload done: its SHA-256 counted here, from what the database has; ready; who added it */
    private Object done(Connection c, long id) throws SQLException, IOException {
        MessageDigest md;
        try {
            md = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
        long n = 0;
        try (PreparedStatement st = c.prepareStatement("select content from rv_file where id = ? and status = 'U'")) {
            st.setLong(1, id);
            try (ResultSet rs = st.executeQuery()) {
                if (!rs.next()) {
                    throw new Http.Fail(404, "not_found", "Το αρχείο " + id + " δεν ανεβαίνει τώρα");
                }
                try (InputStream in = rs.getBlob(1).getBinaryStream()) {
                    byte[] buf = new byte[1 << 20];
                    for (int k; (k = in.read(buf)) > 0; ) {
                        md.update(buf, 0, k);
                        n += k;
                    }
                }
            }
        }
        String sha = HexFormat.of().formatHex(md.digest());
        Db.exec(c, "begin rv_core.file_ready(?, ?, ?); rv_core.seen('FILE', ?, 'ADD'); end;", id, n, sha, id);
        preview(c, id, n);
        return Db.rows(c, "select id, client_id, appt_id, kind, file_name, mime, bytes, sha256, taken_on, note, status, "
                + "has_thumb from rv_client_files where id = ?", id).get(0);
    }

    /** an image: its preview (a JPEG, at most THUMB px), kept beside it; an image it cannot read: none (no error) */
    private static void preview(Connection c, long id, long bytes) throws SQLException {
        List<Map<String, Object>> r = Db.rows(c, "select mime from rv_file where id = ?", id);
        if (bytes > THUMB_MAX_BYTES || !THUMB_OF.matcher(String.valueOf(r.get(0).get("mime"))).matches()) {
            return;
        }
        byte[] jpeg;
        try (PreparedStatement st = c.prepareStatement("select content from rv_file where id = ?")) {
            st.setLong(1, id);
            try (ResultSet rs = st.executeQuery()) {
                rs.next();
                try (InputStream in = rs.getBlob(1).getBinaryStream()) {
                    jpeg = Thumb.of(in, THUMB);
                }
            }
        } catch (IOException | RuntimeException e) {
            System.err.println("== rv-api: no preview of the file " + id + ": " + e);
            return;
        }
        if (jpeg != null) {
            try (PreparedStatement st = c.prepareStatement("update rv_file set thumb = ? where id = ?")) {
                st.setBytes(1, jpeg);
                st.setLong(2, id);
                st.executeUpdate();
            }
        }
    }

    /** the preview of an image, with a ticket (POST /api/clients/{id}/thumbs): the card was seen (VIEW), so not logged */
    private void thumb(HttpExchange ex, long id) throws IOException {
        try (Connection c = db.connection()) {
            try (CallableStatement cs = c.prepareCall("{? = call rv_auth.ticket_user(?, ?)}")) {
                cs.registerOutParameter(1, Types.VARCHAR);
                cs.setString(2, hash(Http.query(ex).getOrDefault("t", "")));
                cs.setLong(3, id);
                cs.execute();
            }
            byte[] b = null;
            try (PreparedStatement st = c.prepareStatement("select thumb from rv_file where id = ? and status in ('R', 'H')")) {
                st.setLong(1, id);
                try (ResultSet rs = st.executeQuery()) {
                    if (rs.next()) {
                        b = rs.getBytes(1);
                    }
                }
            }
            c.rollback();
            if (b == null) {
                throw new Http.Fail(404, "not_found", "Δεν υπάρχει προεπισκόπηση του αρχείου " + id);
            }
            var h = ex.getResponseHeaders();
            h.set("Content-Type", "image/jpeg");
            h.set("Cache-Control", "private, max-age=600");
            h.set("X-Content-Type-Options", "nosniff");
            ex.sendResponseHeaders(200, b.length);
            try (OutputStream o = ex.getResponseBody()) {
                o.write(b);
            }
        } catch (Http.Fail f) {
            sendError(ex, f);
        } catch (SQLException e) {
            sendError(ex, Http.fromSql(e));
        } finally {
            ex.close();
        }
    }

    /**
     * a file itself, with a ticket (POST /api/files/{id}/ticket): streamed from the database, a part of it when asked
     * (Range: a video is played from where one clicks, not downloaded whole first). Shown in the page only an image, a
     * video, a PDF; anything else downloaded (never run here: no HTML, no SVG).
     */
    private void content(HttpExchange ex, long id) throws IOException {
        try (Connection c = db.connection()) {
            String t = Http.query(ex).getOrDefault("t", "");
            String who;
            try (CallableStatement cs = c.prepareCall("{? = call rv_auth.ticket_user(?, ?)}")) {
                cs.registerOutParameter(1, Types.VARCHAR);
                cs.setString(2, hash(t));
                cs.setLong(3, id);
                cs.execute();
                who = cs.getString(1);
            }
            try (PreparedStatement st = c.prepareStatement(
                    "select file_name, mime, bytes, content from rv_file where id = ? and status in ('R', 'H')")) {
                st.setLong(1, id);
                try (ResultSet rs = st.executeQuery()) {
                    if (!rs.next()) {
                        throw new Http.Fail(404, "not_found", "Δεν υπάρχει αρχείο " + id);
                    }
                    String name = rs.getString(1);
                    String mime = rs.getString(2);
                    long size = rs.getLong(3);
                    long from = 0;
                    long to = size - 1;
                    boolean part = false;
                    String range = ex.getRequestHeaders().getFirst("Range");
                    if (range != null) {
                        Matcher m = RANGE.matcher(range.trim());
                        if (m.matches() && !(m.group(1).isEmpty() && m.group(2).isEmpty())) {
                            if (m.group(1).isEmpty()) {                       // the last N bytes
                                from = Math.max(0, size - Long.parseLong(m.group(2)));
                            } else {
                                from = Long.parseLong(m.group(1));
                                if (!m.group(2).isEmpty()) {
                                    to = Math.min(to, Long.parseLong(m.group(2)));
                                }
                            }
                            if (from > to || from >= size) {
                                ex.getResponseHeaders().set("Content-Range", "bytes */" + size);
                                ex.sendResponseHeaders(416, -1);
                                return;
                            }
                            part = true;
                        }
                    }
                    if (from == 0) {                                  // (once, not for every piece of a video)
                        Db.exec(c, "begin dbms_session.set_identifier(?); rv_core.seen('FILE', ?, 'GET'); "
                                + "dbms_session.clear_identifier; end;", who, id);
                        c.commit();
                    }
                    boolean inline = INLINE.matcher(mime).matches();
                    var h = ex.getResponseHeaders();
                    h.set("Content-Type", inline ? mime : "application/octet-stream");
                    h.set("Content-Disposition", (inline ? "inline" : "attachment") + "; filename*=UTF-8''"
                            + java.net.URLEncoder.encode(name, StandardCharsets.UTF_8).replace("+", "%20"));
                    h.set("Accept-Ranges", "bytes");
                    h.set("Cache-Control", "private, no-store");
                    h.set("X-Content-Type-Options", "nosniff");
                    h.set("Referrer-Policy", "no-referrer");
                    if (!"application/pdf".equals(mime)) {
                        h.set("Content-Security-Policy", "default-src 'none'; img-src 'self'; media-src 'self'; "
                                + "style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox");
                    }
                    long len = to - from + 1;
                    if (part) {
                        h.set("Content-Range", "bytes " + from + "-" + to + "/" + size);
                    }
                    if ("HEAD".equals(ex.getRequestMethod())) {
                        h.set("Content-Length", String.valueOf(len));
                        ex.sendResponseHeaders(part ? 206 : 200, -1);
                        return;
                    }
                    ex.sendResponseHeaders(part ? 206 : 200, len);
                    Blob blob = rs.getBlob(4);
                    try (InputStream in = blob.getBinaryStream(from + 1, len); OutputStream o = ex.getResponseBody()) {
                        in.transferTo(o);
                    } catch (IOException e) {
                        // (the viewer went on: a video jumped elsewhere, a page closed)
                    }
                }
            }
            c.rollback();
        } catch (Http.Fail f) {
            sendError(ex, f);
        } catch (SQLException e) {
            sendError(ex, Http.fromSql(e));
        } finally {
            ex.close();
        }
    }

    // -- the values of a body ----------------------------------------------------------------------------------

    private static String setting(Connection c, String name, String fallback) throws SQLException {
        List<Map<String, Object>> r = Db.rows(c, "select value from rv_setting where name = ?", name);
        return r.isEmpty() || r.get(0).get("value") == null ? fallback : String.valueOf(r.get(0).get("value"));
    }

    private static long callId(Connection c, String call, Object... binds) throws SQLException {
        try (CallableStatement cs = c.prepareCall("{? = call " + call + "}")) {
            cs.registerOutParameter(1, Types.NUMERIC);
            for (int i = 0; i < binds.length; i++) {
                if (binds[i] == null) {
                    cs.setNull(i + 2, Types.VARCHAR);
                } else {
                    cs.setObject(i + 2, binds[i]);
                }
            }
            cs.execute();
            return cs.getLong(1);
        }
    }

    private static String req(Map<String, String> q, String name) {
        String v = q.get(name);
        if (v == null || v.isBlank()) {
            throw new Http.Fail(400, "missing", name);
        }
        return v;
    }

    private static String blank(String s) {
        return s == null || s.isBlank() ? null : s;
    }

    private static Timestamp time(Map<String, Object> in, String name) {
        String v = Http.text(in, name, false);
        if (v == null) {
            return null;
        }
        try {
            return Timestamp.valueOf(LocalDateTime.parse(v.length() == 16 ? v + ":00" : v));
        } catch (DateTimeParseException e) {
            throw new Http.Fail(400, "bad_time", name + ": YYYY-MM-DDTHH:MM");
        }
    }

    private static java.sql.Date day(Map<String, Object> in, String name) {
        String v = Http.text(in, name, false);
        if (v == null) {
            return null;
        }
        try {
            return java.sql.Date.valueOf(LocalDate.parse(v));
        } catch (DateTimeParseException e) {
            throw new Http.Fail(400, "bad_date", name + ": YYYY-MM-DD");
        }
    }

    private static Long idOrNull(Map<String, Object> in, String name) {
        String v = Http.text(in, name, false);
        try {
            return v == null ? null : (long) Double.parseDouble(v);
        } catch (NumberFormatException e) {
            throw new Http.Fail(400, "bad_number", name + ": a number");
        }
    }

    private static long reqId(Map<String, Object> in, String name) {
        Long v = idOrNull(in, name);
        if (v == null) {
            throw new Http.Fail(400, "missing", name);
        }
        return v;
    }

    private static Integer intOrNull(Map<String, Object> in, String name) {
        String v = Http.text(in, name, false);
        try {
            return v == null ? null : (int) Double.parseDouble(v);
        } catch (NumberFormatException e) {
            throw new Http.Fail(400, "bad_number", name + ": a number");
        }
    }

    private static Integer intOf(Map<String, Object> in, String name) {
        Integer v = intOrNull(in, name);
        if (v == null) {
            throw new Http.Fail(400, "missing", name);
        }
        return v;
    }

    private static String flag(Map<String, Object> in, String name) {
        Object v = in.get(name);
        return Boolean.TRUE.equals(v) || "Y".equals(v) || "true".equals(v) ? "Y" : "N";
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> asMap(Object o) {
        if (o instanceof Map<?, ?> m) {
            return (Map<String, Object>) m;
        }
        throw new Http.Fail(400, "bad_json", "a JSON object");
    }

    static List<Object> list(Object o) {
        return o instanceof List<?> l ? new ArrayList<>(l) : List.of();
    }
}
