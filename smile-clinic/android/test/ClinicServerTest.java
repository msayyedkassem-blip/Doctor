// In the app's own package on purpose: ClinicServer and HttpWire stay
// package-private, and a test beside them needs no shim to reach them.
package com.smileclinic.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/**
 * The phone that acts as the clinic, driven over a real socket.
 *
 * Everything here is the code that will run on the phone: the same accept
 * loop, the same parsing, the same replies. Only the page is stood in for,
 * because the page is a WebView — and the page half is proven separately in
 * tests/browser-phone-server.mjs, where two real databases sync through it.
 */
public class ClinicServerTest {
    private static int failures = 0;

    private static void check(String what, boolean ok, String detail) {
        System.out.println((ok ? "  ok    " : "  FAIL  ") + what
                + (ok ? "" : "  ->  " + detail));
        if (!ok) failures += 1;
    }

    private static void same(String what, String actual, String expected) {
        check(what, expected.equals(actual), actual + "  (wanted " + expected + ")");
    }

    /** Sends exactly these bytes and reads everything that comes back. */
    private static String exchange(int port, byte[] raw) throws IOException {
        Socket client = new Socket();
        client.connect(new InetSocketAddress("127.0.0.1", port), 4000);
        client.setSoTimeout(8000);
        try {
            try {
                OutputStream out = client.getOutputStream();
                out.write(raw);
                out.flush();
                // Half-close, so the server reaches the end of the request
                // rather than waiting out its timeout. A refusal written
                // before the whole request arrives can also break this
                // write, which is an answer in itself: read on regardless.
                client.shutdownOutput();
            } catch (IOException cutShort) {
                // Fall through and read whatever the server already said.
            }
            InputStream in = client.getInputStream();
            ByteArrayOutputStream back = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int n;
            try {
                while ((n = in.read(buffer)) > 0) back.write(buffer, 0, n);
            } catch (IOException ended) {
                // Reset by a server that refused and closed: same thing.
            }
            return new String(back.toByteArray(), "UTF-8");
        } finally {
            client.close();
        }
    }

    private static String request(int port, String method, String path, String body)
            throws IOException {
        byte[] payload = body == null ? new byte[0] : body.getBytes("UTF-8");
        StringBuilder head = new StringBuilder();
        head.append(method).append(' ').append(path).append(" HTTP/1.1\r\n");
        head.append("Host: 127.0.0.1:").append(port).append("\r\n");
        head.append("Content-Type: application/json\r\n");
        head.append("Content-Length: ").append(payload.length).append("\r\n\r\n");
        ByteArrayOutputStream raw = new ByteArrayOutputStream();
        raw.write(head.toString().getBytes("ISO-8859-1"));
        raw.write(payload);
        return exchange(port, raw.toByteArray());
    }

    private static String bodyOf(String response) {
        int blank = response.indexOf("\r\n\r\n");
        return blank < 0 ? "" : response.substring(blank + 4);
    }

    public static void main(String[] args) throws Exception {
        // ---- what the page was handed -----------------------------------
        final AtomicReference<HttpWire.Request> seen = new AtomicReference<HttpWire.Request>();
        ClinicServer server = new ClinicServer(0, new ClinicServer.Page() {
            @Override public HttpWire.Reply answer(HttpWire.Request request) {
                seen.set(request);
                if ("/api/boom".equals(request.path)) {
                    throw new IllegalStateException("the database is locked");
                }
                if ("/api/nothing".equals(request.path)) return null;
                if ("OPTIONS".equals(request.method)) {
                    return new HttpWire.Reply(204, "text/plain", "");
                }
                // The body is already JSON, as everything the page is sent
                // is: echoing it unescaped is what tests that the reply is
                // written as UTF-8 and measured in bytes.
                String payload = request.body.length() == 0 ? "null" : request.body;
                return HttpWire.Reply.json(200, "{\"saw\":" + payload + "}");
            }
        });
        server.start();
        int port = server.port();
        check("it is listening", port > 0 && server.running(), "port " + port);

        String health = request(port, "GET", "/api/health", null);
        check("a plain GET is answered", health.startsWith("HTTP/1.1 200 OK"), health);
        same("the page saw the path", seen.get().path, "/api/health");
        same("and the method", seen.get().method, "GET");

        // A name in Arabic is two bytes a letter: this is the case a reader
        // that counts characters instead of bytes truncates.
        String arabic = "{\"first_name\":\"رامي\",\"last_name\":\"حداد\"}";
        String echoed = request(port, "POST", "/api/sync/push", arabic);
        same("a body in Arabic arrives whole", seen.get().body, arabic);
        check("and comes back whole", bodyOf(echoed).contains("رامي"), bodyOf(echoed));
        check("an error message is escaped into ASCII",
                HttpWire.quote("رامي").equals("\"\\u0631\\u0627\\u0645\\u064a\""),
                HttpWire.quote("رامي"));
        check("the length is in bytes", echoed.contains("Content-Length: "
                + String.valueOf(bodyOf(echoed).getBytes("UTF-8").length)), echoed);

        // What the page is handed is JSON, and is also safe inside a
        // JavaScript string literal: it reaches the page as one.
        HttpWire.Request built = new HttpWire.Request("POST", "/api/sync/push",
                "{\"name\":\"رامي\",\"note\":\"a \\\"quote\\\" and a \\n newline\"}");
        String asJson = HttpWire.requestJson(built);
        check("the request is handed over as plain ASCII", asJson.matches("\\p{ASCII}+"), asJson);
        check("with the method and path in it",
                asJson.contains("\"method\":\"POST\"")
                    && asJson.contains("\"path\":\"/api/sync/push\""), asJson);
        // Every quote and backslash in the body must be escaped, or the
        // JSON ends early and the page is handed something it cannot read.
        // Six strings — three keys, three values — is twelve real quotes.
        String stripped = asJson.replaceAll("\\\\.", "");
        int quotes = 0;
        for (int i = 0; i < stripped.length(); i += 1) {
            if (stripped.charAt(i) == '"') quotes += 1;
        }
        check("the body's own quotes cannot end it early", quotes == 12,
                quotes + " unescaped quotes in " + asJson);

        // ---- the browser's preflight ------------------------------------
        String preflight = exchange(port, ("OPTIONS /api/sync/register HTTP/1.1\r\n"
                + "Host: 127.0.0.1\r\nOrigin: https://appassets.androidplatform.net\r\n"
                + "Access-Control-Request-Method: POST\r\n\r\n").getBytes("ISO-8859-1"));
        check("a preflight is answered", preflight.startsWith("HTTP/1.1 204"), preflight);
        check("with the origin allowed",
                preflight.contains("Access-Control-Allow-Origin: *"), preflight);
        check("and the headers the page sends",
                preflight.contains("X-Clinic-Request"), preflight);

        // ---- the path, as the page sees it ------------------------------
        request(port, "POST", "/api/sync/pull?since=4", "{}");
        same("a query string is not part of the path", seen.get().path, "/api/sync/pull");
        exchange(port, ("GET http://192.168.1.9:4000/api/health?x=1 HTTP/1.1\r\n"
                + "Host: x\r\n\r\n").getBytes("ISO-8859-1"));
        same("an absolute target still gives a path", seen.get().path, "/api/health");

        // ---- things that go wrong ---------------------------------------
        String junk = exchange(port, "hello?\r\n\r\n".getBytes("ISO-8859-1"));
        check("junk gets a refusal, not a hang", junk.startsWith("HTTP/1.1 400"), junk);

        String empty = exchange(port, new byte[0]);
        check("a connection that says nothing is dropped", empty.length() == 0
                || empty.startsWith("HTTP/1.1 400"), empty);

        String lying = exchange(port, ("POST /api/sync/push HTTP/1.1\r\n"
                + "Content-Length: 400\r\n\r\n{\"a\":1}").getBytes("ISO-8859-1"));
        check("a body shorter than it claims is refused",
                lying.startsWith("HTTP/1.1 400"), lying);

        StringBuilder huge = new StringBuilder("GET /api/health HTTP/1.1\r\n");
        for (int i = 0; i < 400; i += 1) {
            huge.append("X-Padding-").append(i).append(": ")
                .append("0123456789012345678901234567890123456789").append("\r\n");
        }
        huge.append("\r\n");
        String flooded = exchange(port, huge.toString().getBytes("ISO-8859-1"));
        check("a flood of headers is cut off, not read",
                flooded.startsWith("HTTP/1.1 431") || flooded.length() == 0, flooded);

        String boom = request(port, "POST", "/api/boom", "{}");
        check("the page throwing becomes an answer", boom.startsWith("HTTP/1.1 500"), boom);
        check("that says what happened", boom.contains("the database is locked"), boom);

        String silent = request(port, "POST", "/api/nothing", "{}");
        check("the page answering nothing becomes an answer",
                silent.startsWith("HTTP/1.1 500"), silent);

        // ---- two phones at once ------------------------------------------
        final int target = port;
        final int many = 8;
        final CountDownLatch done = new CountDownLatch(many);
        final AtomicInteger good = new AtomicInteger();
        for (int i = 0; i < many; i += 1) {
            final int which = i;
            new Thread(new Runnable() {
                @Override public void run() {
                    try {
                        String answer = request(target, "POST", "/api/sync/pull",
                                "{\"since\":" + which + "}");
                        if (answer.startsWith("HTTP/1.1 200")
                                && answer.contains("\"since\":" + which)) {
                            good.incrementAndGet();
                        }
                    } catch (IOException e) {
                        // counted as a failure by not incrementing
                    } finally {
                        done.countDown();
                    }
                }
            }).start();
        }
        done.await();
        check("eight at once are each answered correctly", good.get() == many,
                good.get() + " of " + many);
        check("and all of them were counted", server.served() >= many + 6,
                String.valueOf(server.served()));

        // ---- switching it off --------------------------------------------
        server.stop();
        check("it stops", !server.running(), "still running");
        // Refused at the connect, or refused a moment later when the first
        // byte is written — loopback does both. What matters is that the
        // other phone gets no answer at all.
        String after;
        try {
            after = request(port, "GET", "/api/health", null);
        } catch (IOException e) {
            after = "";
        }
        check("and nothing can reach it afterwards", after.length() == 0,
                "it still answered: " + after);

        // Starting again on the same port is what a toggle does twice.
        ClinicServer again = new ClinicServer(port, new ClinicServer.Page() {
            @Override public HttpWire.Reply answer(HttpWire.Request request) {
                return HttpWire.Reply.json(200, "{\"again\":true}");
            }
        });
        again.start();
        String back = request(port, "GET", "/api/health", null);
        check("the same port can be taken again", back.contains("\"again\":true"), back);
        again.stop();

        // ---- the address to read out --------------------------------------
        String address = ClinicServer.lanAddress();
        check("there is an address to show, or an honest nothing",
                address == null || address.matches("\\d+\\.\\d+\\.\\d+\\.\\d+"),
                String.valueOf(address));

        System.out.println(failures == 0
                ? "\nClinicServer: all good"
                : "\nClinicServer: " + failures + " failure(s)");
        if (failures > 0) System.exit(1);
    }
}
