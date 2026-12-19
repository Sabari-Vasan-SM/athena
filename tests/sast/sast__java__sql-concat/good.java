import java.sql.*;
import java.util.concurrent.Executor;

public class UserDao {
    private static final String TABLE = "users";
    private Connection conn;
    private Executor executor;

    public ResultSet find(String name) throws SQLException {
        PreparedStatement ps = conn.prepareStatement("SELECT * FROM users WHERE name = ?");
        ps.setString(1, name);
        Statement st = conn.createStatement();
        st.executeQuery("SELECT * FROM " + TABLE + " WHERE active = 1");
        st.executeQuery("SELECT * FROM users " + "WHERE active = 1");
        // st.executeQuery("SELECT * FROM users WHERE name = '" + name + "'");
        String doc = "executeQuery(\"... \" + name)";
        executor.execute(() -> log("done " + name));
        return ps.executeQuery();
    }

    private void log(String s) {}
}
