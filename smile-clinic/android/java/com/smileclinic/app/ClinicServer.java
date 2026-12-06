package com.smileclinic.app;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * One phone being the clinic for the others.
 *
 * A practice with no computer still has two phones, and until now the only
 * thing those two phones could do was carry a file between them by hand. This
 * listens on the clinic's Wi-Fi so the other phone can join this one the same
 * way it would join a computer: a pairing code, then the records — staff
 * accounts included, which is the part a file cannot sensibly carry.
 *
 * It is deliberately small. It does not serve the app, or any file: it takes
 * a request, hands it to the page that owns the database, and writes back
 * what the page says. Every decision about who may ask for what is made
 * there, by the same code the clinic computer runs.
 *
 * Nothing here imports an Android class, so the whole of it — the accepting,
 * the parsing, the timeouts, the replies — runs under `android/test.sh` on a
 * plain JVM. That is the opposite of how this app's other networking went:
 * twice something was written that could only be tried on a phone, and twice
 * it shipped broken.
 */
final class ClinicServer {

    /** The clinic port, same as the computer's, so the address reads the same. */
    static final int PORT = 4000;

    /** How long a connection may hold a thread before it is dropped. */
    private static final int SOCKET_TIMEOUT_MS = 30_000;

    /** Enough for one other phone syncing, and a hard stop on a flood. */
    private static final int WORKERS = 4;

    /** Hands a request to the page and brings back its answer. */
    interface Page {
        HttpWire.Reply answer(HttpWire.Request request) throws Exception;
    }

    private final int port;
    private final Page page;

    private volatile ServerSocket socket;
    private volatile ExecutorService workers;
    private volatile boolean running;
    private volatile int bound;
    private final AtomicInteger served = new AtomicInteger();

    ClinicServer(Page page) {
        this(PORT, page);
    }

    ClinicServer(int port, Page page) {
        this.port = port;
        this.page = page;
    }

    /**
     * Starts listening, or throws.
     *
     * Binding happens here rather than on the accepting thread so that a port
     * already in use is reported to whoever asked for the switch, instead of
     * disappearing into a background thread and leaving the screen claiming
     * the phone is the clinic when it is not.
     */
    synchronized void start() throws IOException {
        if (running) return;
        ServerSocket opening = new ServerSocket();
        opening.setReuseAddress(true);
        opening.bind(new java.net.InetSocketAddress((InetAddress) null, port));
        socket = opening;
        bound = opening.getLocalPort();
        // Daemons: serving the clinic must never be the reason the app's
        // process stays alive after somebody has closed it.
        workers = Executors.newFixedThreadPool(WORKERS, new ThreadFactory() {
            @Override public Thread newThread(Runnable job) {
                Thread worker = new Thread(job, "clinic-request");
                worker.setDaemon(true);
                return worker;
            }
        });
        running = true;

        Thread accepting = new Thread(new Runnable() {
            @Override public void run() { accept(opening); }
        }, "clinic-server");
        accepting.setDaemon(true);
        accepting.start();
    }

    synchronized void stop() {
        running = false;
        ServerSocket open = socket;
        socket = null;
        if (open != null) {
            try { open.close(); } catch (IOException ignored) { }
        }
        ExecutorService pool = workers;
        workers = null;
        if (pool != null) pool.shutdownNow();
    }

    boolean running() {
        return running;
    }

    /** The port actually listened on, which is only `port` once bound. */
    int port() {
        return bound > 0 ? bound : port;
    }

    /** How many requests have been answered since this phone started serving. */
    int served() {
        return served.get();
    }

    private void accept(ServerSocket open) {
        while (running) {
            Socket connection;
            try {
                connection = open.accept();
            } catch (IOException e) {
                // Closing the socket is how stop() wakes this thread up.
                return;
            }
            final Socket client = connection;
            ExecutorService pool = workers;
            if (pool == null) {
                closeQuietly(client);
                return;
            }
            try {
                pool.execute(new Runnable() {
                    @Override public void run() { handle(client); }
                });
            } catch (RuntimeException rejected) {
                // Shutting down, or more at once than this phone will take on.
                refuse(client, 503, "The clinic phone is busy. Try again.");
            }
        }
    }

    private void handle(Socket client) {
        try {
            client.setSoTimeout(SOCKET_TIMEOUT_MS);
            client.setTcpNoDelay(true);
            InputStream in = client.getInputStream();
            OutputStream out = client.getOutputStream();

            HttpWire.Request request;
            try {
                request = HttpWire.read(in);
            } catch (HttpWire.Refused refused) {
                HttpWire.write(out, HttpWire.Reply.json(refused.status,
                        "{\"error\":" + HttpWire.quote(refused.getMessage()) + "}"));
                return;
            }

            HttpWire.Reply reply;
            try {
                reply = page.answer(request);
                if (reply == null) {
                    reply = HttpWire.Reply.json(500,
                            "{\"error\":\"The clinic phone did not answer.\"}");
                }
            } catch (Exception e) {
                // Whatever went wrong inside the page, the other phone gets an
                // answer it can show somebody rather than a dead connection.
                reply = HttpWire.Reply.json(500,
                        "{\"error\":" + HttpWire.quote(describe(e)) + "}");
            }
            HttpWire.write(out, reply);
            served.incrementAndGet();
        } catch (IOException e) {
            // The other phone went away, or the Wi-Fi did. Nothing to say.
        } finally {
            closeQuietly(client);
        }
    }

    private void refuse(Socket client, int status, String message) {
        try {
            HttpWire.write(client.getOutputStream(), HttpWire.Reply.json(status,
                    "{\"error\":" + HttpWire.quote(message) + "}"));
        } catch (IOException ignored) {
            // Nothing further to try.
        } finally {
            closeQuietly(client);
        }
    }

    private static void closeQuietly(Socket client) {
        try { client.close(); } catch (IOException ignored) { }
    }

    static String describe(Throwable e) {
        String message = e.getMessage();
        if (message == null || message.length() == 0) return e.getClass().getSimpleName();
        return message;
    }

    /**
     * The address to read out to whoever is holding the other phone.
     *
     * Taken from the network interfaces rather than from Android's Wi-Fi
     * service, so it is right when the phone is sharing its own hotspot — a
     * practice with no computer often has no router either, and two phones on
     * one hotspot is the whole arrangement.
     */
    static String lanAddress() {
        String hotspot = null;
        String wifi = null;
        try {
            List<NetworkInterface> all =
                    Collections.list(NetworkInterface.getNetworkInterfaces());
            for (NetworkInterface nic : all) {
                if (!nic.isUp() || nic.isLoopback()) continue;
                String name = nic.getName() == null ? "" : nic.getName().toLowerCase();
                for (InetAddress address : Collections.list(nic.getInetAddresses())) {
                    if (!(address instanceof Inet4Address)) continue;
                    if (address.isLoopbackAddress()) continue;
                    String ip = address.getHostAddress();
                    if (ip == null) continue;
                    // A phone sharing its own hotspot carries the clinic, so
                    // that address is the one to prefer when both exist.
                    if (name.startsWith("ap") || name.startsWith("swlan")
                            || name.startsWith("softap") || ip.startsWith("192.168.43.")) {
                        if (hotspot == null) hotspot = ip;
                    } else if (wifi == null) {
                        wifi = ip;
                    }
                }
            }
        } catch (Exception e) {
            return null;
        }
        return hotspot != null ? hotspot : wifi;
    }
}
