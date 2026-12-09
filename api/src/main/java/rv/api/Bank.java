package rv.api;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Map;

/**
 * The bank (bk-api): it checks the password of a user (the users are those of the bank; the appointments keep
 * no password). Its session there is closed at once: the appointments have their own. A wrong password is counted by the bank
 * (and locks the user there after too many).
 */
final class Bank {
    private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10))
            .proxy(java.net.ProxySelector.of(null)).build();
    private final String url;

    Bank(String url) {
        this.url = url == null ? "" : url.trim().replaceAll("/+$", "");
    }

    /** the password right at the bank, or an Http.Fail: 401 wrong, 423 locked there, 503 the bank not there */
    void check(String username, String password) {
        if (url.isEmpty()) {
            throw new Http.Fail(503, "bank_not_set", "Η σύνδεση με το bank δεν έχει ρυθμιστεί (RV_BANK_URL)");
        }
        HttpResponse<String> r;
        try {
            r = post("/api/auth/login", null, Map.of("username", username, "password", password));
        } catch (IOException e) {
            System.err.println("== rv-api: the bank for a login: " + e);
            throw new Http.Fail(503, "bank_unreachable", "Το bank δεν απαντά: δοκίμασε ξανά σε λίγο");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new Http.Fail(503, "bank_unreachable", "Το bank δεν απαντά: δοκίμασε ξανά σε λίγο");
        }
        if (r.statusCode() == 200) {
            Object o = Http.GSON.fromJson(r.body(), Object.class);
            if (o instanceof Map<?, ?> m && m.get("token") instanceof String t) {
                try {                                        // (its session there: of no use here)
                    post("/api/auth/logout", t, Map.of());
                } catch (IOException e) {
                    System.err.println("== rv-api: the bank, its logout: " + e);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return;
            }
        }
        if (r.statusCode() == 401) {
            throw new Http.Fail(401, "bad_login", "Λάθος όνομα χρήστη ή κωδικός");
        }
        if (r.statusCode() == 423) {
            throw new Http.Fail(423, "locked",
                    "Ο λογαριασμός κλειδώθηκε στο bank, μετά από πολλούς λάθος κωδικούς: τον ξεκλειδώνει ένας ADMIN του bank");
        }
        System.err.println("== rv-api: the bank for a login: " + r.statusCode());
        throw new Http.Fail(503, "bank_refused", "Το bank δεν δέχτηκε τη σύνδεση (" + r.statusCode() + ")");
    }

    private HttpResponse<String> post(String path, String token, Object body) throws IOException, InterruptedException {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(url + path)).timeout(Duration.ofSeconds(20))
                .header("Content-Type", "application/json; charset=utf-8")
                .POST(HttpRequest.BodyPublishers.ofString(Http.GSON.toJson(body), StandardCharsets.UTF_8));
        if (token != null) {
            b.header("Authorization", "Bearer " + token);
        }
        return HTTP.send(b.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    }
}
