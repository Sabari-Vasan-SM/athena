import java.security.MessageDigest;
import javax.crypto.Cipher;

public class Crypto {
    public void run() throws Exception {
        MessageDigest md = MessageDigest.getInstance("MD5"); // ruleid
        MessageDigest sha = MessageDigest.getInstance("SHA-1"); // ruleid
        Cipher c1 = Cipher.getInstance("DES/CBC/PKCS5Padding"); // ruleid
        Cipher c2 = Cipher.getInstance("AES/ECB/PKCS5Padding"); // ruleid
        Cipher c3 = Cipher.getInstance("AES"); // ruleid
        Cipher c4 = Cipher.getInstance("RC4"); // ruleid
    }
}
