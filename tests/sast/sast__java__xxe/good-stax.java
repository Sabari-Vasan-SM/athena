import javax.xml.stream.XMLInputFactory;

public class StaxParser {
    // XMLInputFactory.newInstance() without hardening is vulnerable
    public XMLInputFactory factory() {
        XMLInputFactory xif = XMLInputFactory.newInstance();
        xif.setProperty(XMLInputFactory.SUPPORT_DTD, false);
        return xif;
    }
}
