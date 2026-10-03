import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.stream.XMLInputFactory;
import org.w3c.dom.Document;

public class XmlParser {
    public Document parse(java.io.InputStream in) throws Exception {
        DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance(); // ruleid
        DocumentBuilder db = dbf.newDocumentBuilder();
        XMLInputFactory xif = XMLInputFactory.newFactory(); // ruleid
        return db.parse(in);
    }
}
