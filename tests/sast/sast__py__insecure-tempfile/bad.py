import tempfile


def scratch():
    path = tempfile.mktemp(suffix=".txt")  # ruleid
    with open(path, "w") as f:
        f.write("x")
    return path
