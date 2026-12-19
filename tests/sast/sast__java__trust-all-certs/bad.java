import java.security.cert.X509Certificate;
import javax.net.ssl.*;
import org.apache.http.conn.ssl.NoopHostnameVerifier;

public class Insecure {
    TrustManager[] trustAll = new TrustManager[] {
        new X509TrustManager() {
            public void checkClientTrusted(X509Certificate[] chain, String authType) {}
            public void checkServerTrusted(X509Certificate[] chain, String authType) { // ruleid
                // trust everyone
            }
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        }
    };

    HostnameVerifier any = new HostnameVerifier() {
        public boolean verify(String hostname, SSLSession session) { // ruleid
            return true;
        }
    };

    void configure() {
        HttpsURLConnection.setDefaultHostnameVerifier((host, sess) -> true); // ruleid
        Object v = NoopHostnameVerifier.INSTANCE; // ruleid
    }
}
