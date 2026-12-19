import java.security.MessageDigest;
import javax.crypto.Cipher;

public class Crypto {
    public void run() throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        Cipher c1 = Cipher.getInstance("AES/GCM/NoPadding");
        Cipher c2 = Cipher.getInstance("ChaCha20-Poly1305");
        // MessageDigest.getInstance("MD5") is weak
        String doc = "Cipher.getInstance(\"DES\")";
    }
}
