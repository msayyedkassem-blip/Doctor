package com.smileclinic.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * The bytes of one HTTP request and one reply.
 *
 * Deliberately not an HTTP server: it reads exactly the shape the app's own
 * pages send — a method, a path, a few headers and a JSON body — and writes
 * one reply. Anything else is refused rather than guessed at.
 *
 * It touches no Android class, which is the point: a phone serving the clinic
 * over the Wi-Fi is the first networking this app has done for itself, and
 * this is the part that can be tested on a plain JVM instead of on a phone in
 * somebody's hand.
 */
final class HttpWire {

    /** Headers are ASCII, bodies are UTF-8; never decode one as the other. */
    static final String UTF8 = "UTF-8";
    private static final String ASCII = "ISO-8859-1";

    private static final int MAX_HEAD = 16 * 1024;
    /** A first sync of a whole clinic is the biggest body there is. */
    private static final int MAX_BODY = 64 * 1024 * 1024;

    private HttpWire() { }

    /** What the other phone asked for. */
    static final class Request {
        final String method;
        final String path;
        final String body;

        Request(String method, String path, String body) {
            this.method = method;
            this.path = path;
            this.body = body;
        }
    }

    /** What this phone answers. */
    static final class Reply {
        final int status;
        final String contentType;
        final String body;

        Reply(int status, String contentType, String body) {
            this.status = status;
            this.contentType = contentType == null ? "application/json" : contentType;
            this.body = body == null ? "" : body;
        }

        static Reply json(int status, String body) {
            return new Reply(status, "application/json", body);
        }
    }

    /** Raised for a request this is not willing to read; the status is the answer. */
    static final class Refused extends IOException {
        final int status;

        Refused(int status, String why) {
            super(why);
            this.status = status;
        }
    }

    /**
     * Reads one request, or refuses.
     *
     * The head is read a byte at a time looking for the blank line, and the
     * body is then read by Content-Length. A reader would be shorter and
     * wrong: Content-Length counts bytes, and an Arabic name is two or three
     * bytes a letter, so a character-counting read truncates the body of
     * every request that carries one.
     */
    static Request read(InputStream in) throws IOException {
        ByteArrayOutputStream head = new ByteArrayOutputStream();
        int match = 0;
        while (match < 4) {
            int c = in.read();
            if (c < 0) {
                throw new Refused(400, head.size() == 0 ? "nothing sent" : "cut off mid-request");
            }
            // Counting towards the blank line that ends the head. State 2 is
            // "a line just ended", so a newline arriving there is that blank
            // line. Bare newlines are tolerated; some clients send them.
            if (c == '\r') {
                match = (match == 2) ? 3 : 1;
            } else if (c == '\n') {
                if (match == 2 || match == 3) match = 4;
                else match = 2;
            } else {
                match = 0;
            }
            head.write(c);
            if (head.size() > MAX_HEAD) throw new Refused(431, "headers too long");
        }

        String[] lines = head.toString(ASCII).split("\r\n|\n");
        if (lines.length == 0) throw new Refused(400, "no request line");

        String[] parts = lines[0].trim().split("\\s+");
        if (parts.length < 2) throw new Refused(400, "not an HTTP request");
        if (parts.length > 2 && !parts[2].startsWith("HTTP/")) {
            throw new Refused(400, "not an HTTP request");
        }
        String method = parts[0].toUpperCase();
        String target = parts[1];

        // An absolute form ("POST http://host/path") is legal, and a proxy
        // would send one. Keep the path either way.
        int scheme = target.indexOf("://");
        if (scheme >= 0) {
            int slash = target.indexOf('/', scheme + 3);
            target = slash < 0 ? "/" : target.substring(slash);
        }
        int query = target.indexOf('?');
        if (query >= 0) target = target.substring(0, query);
        if (!target.startsWith("/")) throw new Refused(400, "not a path");

        long length = 0;
        for (int i = 1; i < lines.length; i += 1) {
            String line = lines[i];
            int colon = line.indexOf(':');
            if (colon < 0) continue;
            if (!line.substring(0, colon).trim().equalsIgnoreCase("content-length")) continue;
            try {
                length = Long.parseLong(line.substring(colon + 1).trim());
            } catch (NumberFormatException e) {
                throw new Refused(400, "unreadable length");
            }
            if (length < 0) throw new Refused(400, "unreadable length");
            if (length > MAX_BODY) throw new Refused(413, "too much at once");
        }

        byte[] body = new byte[(int) length];
        int read = 0;
        while (read < body.length) {
            int n = in.read(body, read, body.length - read);
            if (n < 0) throw new Refused(400, "body shorter than it said");
            read += n;
        }
        return new Request(method, target, new String(body, UTF8));
    }

    /**
     * Writes one reply and nothing more.
     *
     * The connection is closed afterwards, so there is no keep-alive to get
     * wrong: the page opens a connection for each request.
     *
     * The permissive origin is on purpose. The page doing the asking is
     * served from inside the other phone's own app, which gives it an origin
     * this phone can neither know nor name, and the whole point is that it is
     * a different device. What guards these routes is the pairing code and
     * then the device token, exactly as on the clinic computer — not the
     * browser's idea of who is allowed to ask.
     */
    static void write(OutputStream out, Reply reply) throws IOException {
        byte[] body = reply.body.getBytes(UTF8);
        StringBuilder head = new StringBuilder();
        head.append("HTTP/1.1 ").append(reply.status).append(' ')
            .append(reason(reply.status)).append("\r\n");
        head.append("Content-Type: ").append(reply.contentType)
            .append("; charset=utf-8\r\n");
        head.append("Content-Length: ").append(body.length).append("\r\n");
        head.append("Access-Control-Allow-Origin: *\r\n");
        head.append("Access-Control-Allow-Headers: Content-Type, X-Clinic-Request\r\n");
        head.append("Access-Control-Allow-Methods: POST, GET, OPTIONS\r\n");
        head.append("Access-Control-Max-Age: 600\r\n");
        head.append("Cache-Control: no-store\r\n");
        head.append("Connection: close\r\n\r\n");
        out.write(head.toString().getBytes(ASCII));
        out.write(body);
        out.flush();
    }

    static String reason(int status) {
        switch (status) {
            case 200: return "OK";
            case 204: return "No Content";
            case 400: return "Bad Request";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 405: return "Method Not Allowed";
            case 408: return "Request Timeout";
            case 413: return "Payload Too Large";
            case 431: return "Request Header Fields Too Large";
            case 500: return "Internal Server Error";
            case 503: return "Service Unavailable";
            default: return "Status";
        }
    }

    /**
     * The request as the page is given it.
     *
     * Everything outside printable ASCII is escaped, so the result is safe
     * both as JSON and as the contents of a JavaScript string literal — which
     * is how it reaches the page, through evaluateJavascript.
     */
    static String requestJson(Request request) {
        return "{\"method\":" + quote(request.method)
            + ",\"path\":" + quote(request.path)
            + ",\"body\":" + quote(request.body) + "}";
    }

    /** A JSON string literal, for the small replies written here rather than in the page. */
    static String quote(String value) {
        StringBuilder out = new StringBuilder("\"");
        String text = value == null ? "" : value;
        for (int i = 0; i < text.length(); i += 1) {
            char c = text.charAt(i);
            if (c == '"' || c == '\\') out.append('\\').append(c);
            else if (c == '\n') out.append("\\n");
            else if (c == '\r') out.append("\\r");
            else if (c == '\t') out.append("\\t");
            else if (c < 0x20 || c > 0x7e) out.append(String.format("\\u%04x", (int) c));
            else out.append(c);
        }
        return out.append('"').toString();
    }
}
