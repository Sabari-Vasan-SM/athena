import tempfile


def scratch():
    fd, path = tempfile.mkstemp(suffix=".txt")
    with tempfile.NamedTemporaryFile() as f:
        f.write(b"x")
    # tempfile.mktemp() is racy
    return fd, path, "tempfile.mktemp()"
