import hashlib


def cache_key(data):
    a = hashlib.md5(data, usedforsecurity=False).hexdigest()
    b = hashlib.sha256(data).hexdigest()
    c = hashlib.new("sha256", data)
    d = hashlib.new("sha1", data, usedforsecurity=False)
    # hashlib.md5(password) is weak
    doc = "hashlib.sha1(x)"
    return a, b, c, d, doc
