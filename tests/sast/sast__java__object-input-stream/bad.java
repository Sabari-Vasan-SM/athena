import java.beans.XMLDecoder;
import java.io.*;

public class Loader {
    public Object load(InputStream in) throws Exception {
        ObjectInputStream ois = new ObjectInputStream(in); // ruleid
        return ois.readObject();
    }

    public Object loadXml(InputStream in) {
        XMLDecoder d = new XMLDecoder(in); // ruleid
        return d.readObject();
    }
}
