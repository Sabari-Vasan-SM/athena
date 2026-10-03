def find_user(cursor, name, order):
    cursor.execute(f"SELECT * FROM users WHERE name = '{name}'")  # ruleid
    cursor.execute("SELECT * FROM users WHERE name = '%s'" % name)  # ruleid
    cursor.execute("SELECT * FROM users ORDER BY {}".format(order))  # ruleid
    cursor.execute("DELETE FROM users WHERE name = '" + name + "'")  # ruleid
    cursor.executemany(  # ruleid
        f"INSERT INTO log (user) VALUES ('{name}')",
        [],
    )
    return User.objects.raw(f"SELECT * FROM app_user WHERE name = '{name}'")  # ruleid


def legacy(qs, name):
    return qs.extra(where=[f"name = '{name}'"])  # ruleid
