import java.sql.*;
import javax.persistence.EntityManager;

public class UserDao {
    private Connection conn;
    private EntityManager em;

    public ResultSet find(String name) throws SQLException {
        Statement st = conn.createStatement();
        return st.executeQuery("SELECT * FROM users WHERE name = '" + name + "'"); // ruleid
    }

    public void delete(String id) throws SQLException {
        conn.createStatement().execute("DELETE FROM users WHERE id = " + id); // ruleid
        PreparedStatement ps = conn.prepareStatement("SELECT * FROM t ORDER BY " + id); // ruleid
        em.createQuery("FROM User u WHERE u.name = '" + id + "'"); // ruleid
        em.createNativeQuery(String.format("SELECT * FROM users WHERE id = %s", id)); // ruleid
    }
}
