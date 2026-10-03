import java.io.IOException;
import java.util.List;

public class Tools {
    public void ping(String host, List<String> command) throws IOException {
        Runtime.getRuntime().exec("uptime");
        Runtime.getRuntime().exec(new String[] {"ping", "-c", "1", host});
        new ProcessBuilder("git", "log", "--oneline").start();
        new ProcessBuilder("ping", "-c", "1", host).start();
        new ProcessBuilder(command).start();
        // Runtime.getRuntime().exec("ping " + host) is unsafe
        String doc = "new ProcessBuilder(\"sh\", \"-c\", cmd)";
    }
}
