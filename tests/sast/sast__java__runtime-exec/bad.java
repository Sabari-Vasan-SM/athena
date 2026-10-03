import java.io.IOException;
import javax.servlet.http.HttpServletRequest;

public class Tools {
    public void ping(HttpServletRequest req) throws IOException {
        String host = req.getParameter("host");
        Runtime.getRuntime().exec("ping -c 1 " + host); // ruleid
        Runtime.getRuntime().exec(req.getParameter("cmd")); // ruleid
        new ProcessBuilder("sh", "-c", "nslookup " + host).start(); // ruleid
        Runtime.getRuntime().exec(new String[] {"/bin/bash", "-c", host}); // ruleid
    }
}
