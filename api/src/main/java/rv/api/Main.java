package rv.api;

import com.sun.net.httpserver.HttpServer;

import java.net.InetSocketAddress;
import java.util.concurrent.Executors;

/**
 * rv-api: the REST service and the pages of the appointments. Its settings come from the environment (no password
 * in a file or in an argument):
 *
 * <pre>
 *   RV_API_BIND      the address it listens on (127.0.0.1: only this computer; 0.0.0.0: the network)
 *   RV_API_PORT      its port (8096)
 *   RV_DB_URL        the database (jdbc:oracle:thin:/@RV_DB: the alias of the wallet)
 *   RV_TNS_ADMIN     the folder of tnsnames.ora and sqlnet.ora, and of the wallet
 *   RV_WALLET        the folder of the wallet (RV_TNS_ADMIN/forms_wallet)
 *   RV_DB_USER, RV_DB_PASSWORD   without a wallet (a test database): user and password
 *   RV_BANK_URL      bk-api, that checks the passwords of the users (e.g. http://127.0.0.1:8081)
 *   RV_REMIND_MINUTES   how often the reminders of the appointments are sent (5; 0: never by itself)
 *   RV_SMS_PASSWORD, RV_SMTP_PASSWORD   of the SMS gateway (the phone) and of the email (the Secret rv-remind)
 * </pre>
 */
public final class Main {
    private Main() {
    }

    public static void main(String[] args) throws Exception {
        System.setProperty("java.awt.headless", "true");       // (the previews of images: no screen)
        String bind = env("RV_API_BIND", "127.0.0.1");
        int port = Integer.parseInt(env("RV_API_PORT", "8096"));
        Db db = Db.fromEnvironment();
        HttpServer server = HttpServer.create(new InetSocketAddress(bind, port), 64);
        Remind remind = new Remind(db, System.getenv("RV_SMS_PASSWORD"), System.getenv("RV_SMTP_PASSWORD"));
        new Api(db, new Bank(env("RV_BANK_URL", "")), remind).register(server);
        Web.register(server);
        // more threads than ee-api: an upload or a video holds one while it lasts
        server.setExecutor(Executors.newFixedThreadPool(24));
        server.start();
        remind.start(Integer.parseInt(env("RV_REMIND_MINUTES", "5")));
        System.out.println("== rv-api: http://" + bind + ":" + port + "/");
    }

    static String env(String name, String fallback) {
        String v = System.getenv(name);
        return v == null || v.isBlank() ? fallback : v;
    }
}
