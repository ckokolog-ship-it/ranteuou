package rv.api;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.sql.CallableStatement;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Types;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * The reminders of the appointments (docs/ODIGIES.md §4β): the day before, from REMIND_HOUR, to the clients who
 * agreed, by SMS and by email. What is due: the view RV_REMIND_DUE; each one taken by rv_core.remind_take (of the two
 * replicas, one sends it), sent, then rv_core.remind_done.
 *
 * <pre>
 *   SMS     an Android phone of the practice with the app "SMS Gateway for Android" (its local server):
 *           POST SMS_URL/message, {"message": ..., "phoneNumbers": [...]}, basic auth SMS_USER / RV_SMS_PASSWORD
 *   email   SMTP: SMTP_HOST, SMTP_PORT (587), SMTP_SECURITY (STARTTLS, SSL, NONE), SMTP_USER / RV_SMTP_PASSWORD,
 *           SMTP_FROM
 * </pre>
 *
 * The settings in RV_SETTING (the page «Ρυθμίσεις»), the passwords only in the environment (the Secret rv-remind):
 * never in the database or a file of the repo. RV_REMIND_MINUTES: how often (5; 0: never by itself).
 */
final class Remind {
    private static final DateTimeFormatter DATE = DateTimeFormatter.ofPattern("d/M");
    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("HH:mm");
    private static final String[] DAYS = {"Δευτέρα", "Τρίτη", "Τετάρτη", "Πέμπτη", "Παρασκευή", "Σάββατο", "Κυριακή"};
    private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

    private final Db db;
    private final String smsPassword;
    private final String smtpPassword;

    Remind(Db db, String smsPassword, String smtpPassword) {
        this.db = db;
        this.smsPassword = smsPassword == null ? "" : smsPassword;
        this.smtpPassword = smtpPassword == null ? "" : smtpPassword;
    }

    /** every RV_REMIND_MINUTES (5) minutes, the first a minute after the start */
    void start(int minutes) {
        if (minutes <= 0) {
            return;
        }
        ScheduledExecutorService s = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "rv-remind");
            t.setDaemon(true);
            return t;
        });
        s.scheduleWithFixedDelay(() -> {
            try {
                Map<String, Object> r = run();
                if (((Number) r.get("sent")).intValue() + ((Number) r.get("failed")).intValue() > 0) {
                    System.out.println("== rv-api reminders: " + r);
                }
            } catch (Exception | Error e) {                     // (never the end of the timer)
                System.err.println("== rv-api reminders: " + e);
            }
        }, 1, minutes, TimeUnit.MINUTES);
    }

    /** the settings of the reminders that the pages show: which ways are set up (never a password) */
    Map<String, Object> state(Connection c) throws SQLException {
        Map<String, String> s = settings(c);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("on", "Y".equals(s.get("REMIND_ON")));
        out.put("sms", smsReady(s));
        out.put("email", mailReady(s));
        out.put("sms_password", !smsPassword.isEmpty());
        out.put("smtp_password", !smtpPassword.isEmpty());
        return out;
    }

    /** one round: what is due, sent; {sent, failed, skipped} (skipped: taken by the other, or no way to send it) */
    synchronized Map<String, Object> run() throws SQLException {
        int sent = 0;
        int failed = 0;
        int skipped = 0;
        try (Connection c = db.connection()) {
            Map<String, String> s = settings(c);
            if ("Y".equals(s.get("REMIND_ON")) && (smsReady(s) || mailReady(s))) {
                List<Map<String, Object>> due = Db.rows(c, """
                        select appt_id, channel, sent_to, starts_at, first_name, last_name, service_name, resource_name
                        from rv_remind_due order by starts_at, appt_id, channel""");
                c.commit();
                for (Map<String, Object> d : due) {
                    String channel = (String) d.get("channel");
                    String to = "SMS".equals(channel) ? mobile((String) d.get("sent_to")) : (String) d.get("sent_to");
                    if (to == null || ("SMS".equals(channel) ? !smsReady(s) : !mailReady(s))) {
                        skipped++;                                  // (a landline; that way not set up)
                        continue;
                    }
                    Long id = take(c, ((Number) d.get("appt_id")).longValue(), channel, to);
                    c.commit();
                    if (id == null) {
                        skipped++;
                        continue;
                    }
                    String error = null;
                    try {
                        String text = text(s, d);
                        if ("SMS".equals(channel)) {
                            sms(s, to, text);
                        } else {
                            mail(s, to, subject(s, d), text + "\n\n(Αυτόματο μήνυμα· μην απαντάτε σε αυτό.)");
                        }
                    } catch (IOException | RuntimeException e) {
                        error = e.getMessage() == null ? e.toString() : e.getMessage();
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        error = "interrupted";
                    }
                    Db.exec(c, "begin rv_core.remind_done(?, ?, ?); end;", id, error == null ? "Y" : "N", error);
                    c.commit();
                    if (error == null) {
                        sent++;
                    } else {
                        failed++;
                    }
                }
            }
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("sent", sent);
        out.put("failed", failed);
        out.put("skipped", skipped);
        return out;
    }

    /** a try of one way, from the page of the settings: to a phone or an email given there (the ADMIN) */
    void test(Connection c, String channel, String to) throws IOException, InterruptedException, SQLException {
        Map<String, String> s = settings(c);
        String clinic = s.getOrDefault("REMIND_CLINIC", "Το ιατρείο");
        String text = clinic + ": δοκιμαστικό μήνυμα των υπενθυμίσεων.";
        if ("SMS".equals(channel)) {
            String m = mobile(to);
            if (!smsReady(s) || m == null) {
                throw new Http.Fail(400, "bad_sms", "SMS: η διεύθυνση του κινητού (SMS_URL) και ένα κινητό (69...)");
            }
            sms(s, m, text);
        } else if ("EMAIL".equals(channel)) {
            if (!mailReady(s) || to == null || !to.matches("^[^@\\s<>]+@[^@\\s<>]+\\.[^@\\s<>]+$")) {
                throw new Http.Fail(400, "bad_email", "Email: SMTP_HOST, SMTP_FROM και ένα email");
            }
            mail(s, to.trim(), clinic + ": δοκιμή", text);
        } else {
            throw new Http.Fail(400, "bad_channel", "SMS ή EMAIL");
        }
    }

    // -- the text ------------------------------------------------------------------------------------------------

    /** REMIND_TEXT, or the default; {name} {day} {date} {time} {service} {resource} {clinic} {phone} */
    static String text(Map<String, String> s, Map<String, Object> d) {
        String phone = s.getOrDefault("REMIND_PHONE", "");
        String t = s.get("REMIND_TEXT");
        if (t == null || t.isBlank()) {
            t = "{clinic}: υπενθύμιση του ραντεβού σας {day} {date} στις {time} ({service}, {resource})."
                    + (phone.isBlank() ? "" : " Για αλλαγή ή ακύρωση: {phone}");
        }
        LocalDateTime at = when(String.valueOf(d.get("starts_at")));
        return t.replace("{name}", String.valueOf(d.get("first_name")))
                .replace("{day}", DAYS[at.getDayOfWeek().getValue() - 1])
                .replace("{date}", at.format(DATE))
                .replace("{time}", at.format(TIME))
                .replace("{service}", String.valueOf(d.get("service_name")))
                .replace("{resource}", String.valueOf(d.get("resource_name")))
                .replace("{clinic}", s.getOrDefault("REMIND_CLINIC", "Το ιατρείο"))
                .replace("{phone}", phone);
    }

    private static String subject(Map<String, String> s, Map<String, Object> d) {
        LocalDateTime at = when(String.valueOf(d.get("starts_at")));
        return s.getOrDefault("REMIND_CLINIC", "Το ιατρείο") + ": υπενθύμιση ραντεβού " + at.format(DATE) + " "
                + at.format(TIME);
    }

    private static LocalDateTime when(String iso) {
        return iso.length() == 10 ? LocalDate.parse(iso).atStartOfDay() : LocalDateTime.parse(iso);
    }

    /** a mobile for an SMS, international: 69xxxxxxxx -> +3069xxxxxxxx; 0030 -> +30; +... kept; else null (landline) */
    static String mobile(String phone) {
        if (phone == null) {
            return null;
        }
        String p = phone.replaceAll("[\\s.\\-()]", "");
        if (p.startsWith("00")) {
            p = "+" + p.substring(2);
        }
        if (p.matches("^69[0-9]{8}$")) {
            return "+30" + p;
        }
        if (p.matches("^\\+30[0-9]{10}$")) {
            return p.startsWith("+3069") ? p : null;
        }
        return p.matches("^\\+[1-9][0-9]{7,14}$") ? p : null;
    }

    // -- the ways ------------------------------------------------------------------------------------------------

    private boolean smsReady(Map<String, String> s) {
        return !s.getOrDefault("SMS_URL", "").isBlank();
    }

    private boolean mailReady(Map<String, String> s) {
        return !s.getOrDefault("SMTP_HOST", "").isBlank() && !s.getOrDefault("SMTP_FROM", "").isBlank();
    }

    private void sms(Map<String, String> s, String to, String text) throws IOException, InterruptedException {
        String url = s.get("SMS_URL").replaceAll("/+$", "") + "/message";
        String body = Http.GSON.toJson(Map.of("message", text, "phoneNumbers", List.of(to)));
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(20))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8));
        String user = s.getOrDefault("SMS_USER", "");
        if (!user.isBlank()) {
            b.header("Authorization", "Basic " + Base64.getEncoder()
                    .encodeToString((user + ":" + smsPassword).getBytes(StandardCharsets.UTF_8)));
        }
        HttpResponse<String> r = HTTP.send(b.build(), HttpResponse.BodyHandlers.ofString());
        if (r.statusCode() / 100 != 2) {
            String said = r.body() == null ? "" : r.body().replaceAll("\\s+", " ");
            throw new IOException("SMS: HTTP " + r.statusCode() + " " + said.substring(0, Math.min(200, said.length())));
        }
    }

    private void mail(Map<String, String> s, String to, String subject, String text) throws IOException {
        int port;
        try {
            port = Integer.parseInt(s.getOrDefault("SMTP_PORT", "587"));
        } catch (NumberFormatException e) {
            port = 587;
        }
        Smtp.send(s.get("SMTP_HOST"), port, s.getOrDefault("SMTP_SECURITY", "STARTTLS"), s.getOrDefault("SMTP_USER", ""),
                smtpPassword, s.get("SMTP_FROM"), to, subject, text);
    }

    // -- the database --------------------------------------------------------------------------------------------

    private static Map<String, String> settings(Connection c) throws SQLException {
        Map<String, String> s = new LinkedHashMap<>();
        for (Map<String, Object> r : Db.rows(c, "select name, value from rv_setting where name like 'REMIND\\_%' escape '\\' "
                + "or name like 'SMS\\_%' escape '\\' or name like 'SMTP\\_%' escape '\\'")) {
            if (r.get("value") != null) {
                s.put(((String) r.get("name")).toUpperCase(Locale.ROOT), (String) r.get("value"));
            }
        }
        return s;
    }

    private static Long take(Connection c, long apptId, String channel, String to) throws SQLException {
        try (CallableStatement cs = c.prepareCall("{? = call rv_core.remind_take(?, ?, ?)}")) {
            cs.registerOutParameter(1, Types.NUMERIC);
            cs.setLong(2, apptId);
            cs.setString(3, channel);
            cs.setString(4, to);
            cs.execute();
            long v = cs.getLong(1);
            return cs.wasNull() ? null : v;
        }
    }
}
