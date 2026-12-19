def find_user(cursor, name, order):
    cursor.execute("SELECT * FROM users WHERE name = %s", (name,))
    cursor.execute("SELECT * FROM users WHERE name = %(name)s", {"name": name})
    cursor.execute("SELECT * FROM users WHERE name = ?", [name])
    cursor.executemany("INSERT INTO log (user) VALUES (%s)", [(n,) for n in [name]])
    query = "SELECT 1"
    cursor.execute(query)
    # cursor.execute(f"SELECT * FROM users WHERE name = '{name}'") — don't
    doc = "cursor.execute('...' % name)"
    return User.objects.raw("SELECT * FROM app_user WHERE name = %s", [name])


def legacy(qs, name):
    return qs.extra(where=["name = %s"], params=[name])


def ping(c):
    from sqlalchemy import text
    c.execute(text("SELECT 1"))
    c.execute(get_query("users"), (1,))
