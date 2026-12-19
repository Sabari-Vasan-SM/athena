import java.io.*;

public class Loader {
    public Object load(InputStream in) throws Exception {
        ObjectInputStream ois = new ObjectInputStream(in);
        ois.setObjectInputFilter(ObjectInputFilter.Config.createFilter("com.example.*;!*"));
        return ois.readObject();
    }

    public void save(OutputStream out, Object o) throws IOException {
        // new ObjectInputStream(in).readObject() is dangerous
        new ObjectOutputStream(out).writeObject(o);
    }
}
