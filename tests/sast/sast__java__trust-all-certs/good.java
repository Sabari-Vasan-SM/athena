import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import javax.net.ssl.*;

public class Pinned implements X509TrustManager {
    private final X509TrustManager delegate;

    Pinned(X509TrustManager d) { this.delegate = d; }

    public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
        delegate.checkClientTrusted(chain, authType);
    }

    public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
        delegate.checkServerTrusted(chain, authType);
    }

    public X509Certificate[] getAcceptedIssuers() { return delegate.getAcceptedIssuers(); }

    HostnameVerifier strict = new HostnameVerifier() {
        public boolean verify(String hostname, SSLSession session) {
            return "api.example.com".equals(hostname);
        }
    };
    // ALLOW_ALL_HOSTNAME_VERIFIER must not be used
}
